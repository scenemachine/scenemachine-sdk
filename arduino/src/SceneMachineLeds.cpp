/**
 * SceneMachineLeds.cpp: the layers' pixels, on a real strip, sent by the
 * ESP32's RMT.
 *
 * A few words:
 * - RMT: the part of an ESP32 that sends a train of timed pulses by itself,
 *   once it's told what they are.
 * - Bytes encoder: the RMT's way of turning each byte into pulses as it
 *   goes, so the pixels need only their own 3 bytes each in memory.
 * - Latch: the pause, the data line held low, that tells the strip a frame
 *   is over and to light it.
 */

#if defined(ESP32)   // the hub and LED strips are ESP32-only

#include "SceneMachineLeds.h"

#include <driver/gpio.h>

#include "SceneMachineStore.h"

// The RMT's clock, 10 MHz: each tick is a tenth of a microsecond.
static const uint32_t TICKS_PER_SECOND = 10000000;

// A WS2812 bit, in ticks: a 0 is 0.4 us high then 0.8 us low, a 1 is 0.8
// high then 0.4 low.
static const uint16_t SHORT_TICKS = 4;
static const uint16_t LONG_TICKS = 8;

// The latch, in microseconds. Older WS2812s need 50; newer ones 280.
static const uint32_t LATCH_MICROS = 300;

// A WS2812's current, in milliamps: each color at full, and a dark pixel.
static const uint32_t RED_MA = 16;
static const uint32_t GREEN_MA = 11;
static const uint32_t BLUE_MA = 15;
static const uint32_t DARK_MA = 1;


void SceneMachineLeds::begin(SceneMachineDevice &me) {
  me_ = &me;
  me.addSetting("pin", (long)pin_);
  me.addSetting("pixels", (long)count_);
  me.addSetting("order", layout_);
  me.addSetting("power", (long)powerLimit_);
  me.addSetting("reversed", reversed_ ? 1 : 0);
  if (windowTotal_ == 0) {
    me.addSetting("window", 0);
  } else {
    char window[16];
    snprintf(window, sizeof(window), "%u,%u", windowStart_, windowTotal_);
    me.addSetting("window", window);
  }
  settingsVersion_ = me.settingsVersion() - 1;   // read them at the start
  sceneMachineOnFlash(beforeFlash, this);
}


/**
 * Lets a frame on its way finish before the device writes to flash: while
 * the chip writes, the interrupt that refills the RMT can't run, and the
 * strip would take the gap for the frame's end and show a garbled one (an
 * update writes many times a second, so the strip flickered all through
 * it). A long strip's frame takes a few milliseconds.
 */
void SceneMachineLeds::beforeFlash(void *self) {
  SceneMachineLeds *leds = (SceneMachineLeds *)self;
  if (leds->channel_) rmt_tx_wait_all_done(leds->channel_, 100);
}


/**
 * Takes the strip's settings from the device, after the page changed one.
 * A value that doesn't make sense, like 0 pixels or a layout of "xyz",
 * leaves that one as it was.
 */
void SceneMachineLeds::readSettings() {
  settingsVersion_ = me_->settingsVersion();
  long pin = me_->setting("pin").toInt();
  if (pin != pin_ && validPin(pin)) setPin(pin);
  long pixels = me_->setting("pixels").toInt();
  if (pixels > 0 && pixels <= SM_MAX_PIXELS && pixels != count_) {
    setPixels(pixels);
  }
  setLayout(me_->setting("order").text());
  long power = me_->setting("power").toInt();
  if (power >= 0) powerLimit_ = power;
  setReversed(me_->setting("reversed").toBool());
  SceneMachineValue window = me_->setting("window");
  long start = window.item(0).toInt();
  long total = window.item(1).toInt();
  if (window.count() == 2 && start >= 0 && total > 0 &&
      total <= 65535 && start < total) {
    setWindow(start, total);
  } else {
    setWindow(0, 0);
  }
}


void SceneMachineLeds::setPin(int pin) {
  pin_ = pin;
  stop();
}


bool SceneMachineLeds::validPin(long pin) {
#if CONFIG_IDF_TARGET_ESP32C3
  // Not 9 (the boot button), 11 to 17 (the flash), 18 and 19 (USB), or 20
  // and 21 (UART0, whose boot log would flicker the strip).
  return (pin >= 0 && pin <= 8) || pin == 10;
#elif CONFIG_IDF_TARGET_ESP32S3
  // Not 0, 3, 45 or 46 (strapping), 19 and 20 (USB), or 26 to 37 (the
  // flash, and PSRAM on boards that have it).
  return pin == 1 || pin == 2 || (pin >= 4 && pin <= 18) || pin == 21 ||
         (pin >= 38 && pin <= 44) || pin == 47 || pin == 48;
#else
  return pin >= 0 && GPIO_IS_VALID_OUTPUT_GPIO(pin);
#endif
}


/**
 * A strip keeps showing what it was last sent, so when it's made shorter,
 * the pixels past its new end have to be sent black, or they'd stay lit
 * (as they would while counting a strip's length down). shown_ remembers
 * how far the frames sent reached, and the next frame goes that far, black
 * past the new end. It's kept through any number of changes before that
 * frame: several quick ones used to leave the tail of an earlier length lit.
 */
void SceneMachineLeds::setPixels(uint16_t count) {
  count_ = count;
  stop();
}


bool SceneMachineLeds::setLayout(const char *layout) {
  if (strlen(layout) != 3) return false;
  const char *red = strchr(layout, 'r');
  const char *green = strchr(layout, 'g');
  const char *blue = strchr(layout, 'b');
  if (!red || !green || !blue) return false;
  order_[0] = red - layout;
  order_[1] = green - layout;
  order_[2] = blue - layout;
  strcpy(layout_, layout);
  drawn_ = false;
  return true;
}


void SceneMachineLeds::setReversed(bool reversed) {
  if (reversed != reversed_) drawn_ = false;
  reversed_ = reversed;
}


void SceneMachineLeds::setWindow(uint16_t start, uint16_t total) {
  if (start != windowStart_ || total != windowTotal_) drawn_ = false;
  windowStart_ = total ? start : 0;
  windowTotal_ = total;
}


void SceneMachineLeds::setState(const SceneMachineMessage &state) {
  if (!layers_.setState(state, millis())) {
    Serial.printf("# Unknown effect: %s\n", state["effect"].text());
  }
  drawn_ = false;
}


/**
 * Called by the RMT, from an interrupt, when a frame has gone out. It only
 * notes the time, for the latch.
 */
bool SceneMachineLeds::sent(rmt_channel_handle_t channel,
                            const rmt_tx_done_event_data_t *event,
                            void *self) {
  (void)channel;
  (void)event;
  SceneMachineLeds *leds = (SceneMachineLeds *)self;
  leds->sentAt_ = micros();
  leds->sending_ = false;
  return false;
}


/**
 * Sets the RMT up with the pin and length, once they're both known, and
 * again if one changes.
 *
 * @returns false if the chip refused, with a note on Serial
 */
bool SceneMachineLeds::start() {
  // Black past count_, as far as the strip may still be lit; never written.
  pixels_ = (uint8_t *)calloc(frameLength(), 3);

  rmt_tx_channel_config_t channel = {};
  channel.gpio_num = (gpio_num_t)pin_;
  channel.clk_src = RMT_CLK_SRC_DEFAULT;
  channel.resolution_hz = TICKS_PER_SECOND;
  channel.mem_block_symbols = SOC_RMT_MEM_WORDS_PER_CHANNEL;
  channel.trans_queue_depth = 1;

  rmt_bytes_encoder_config_t bits = {};
  bits.bit0.level0 = 1;
  bits.bit0.duration0 = SHORT_TICKS;
  bits.bit0.level1 = 0;
  bits.bit0.duration1 = LONG_TICKS;
  bits.bit1.level0 = 1;
  bits.bit1.duration0 = LONG_TICKS;
  bits.bit1.level1 = 0;
  bits.bit1.duration1 = SHORT_TICKS;
  bits.flags.msb_first = 1;

  rmt_tx_event_callbacks_t callbacks = {};
  callbacks.on_trans_done = sent;

  if (!pixels_ || rmt_new_tx_channel(&channel, &channel_) != ESP_OK ||
      rmt_new_bytes_encoder(&bits, &encoder_) != ESP_OK ||
      rmt_tx_register_event_callbacks(channel_, &callbacks, this) != ESP_OK ||
      rmt_enable(channel_) != ESP_OK) {
    Serial.printf("# The strip on pin %d couldn't be set up\n", pin_);
    stop();
    failed_ = true;
    return false;
  }
  sending_ = false;
  sentAt_ = micros();
  started_ = true;
  drawn_ = false;
  return true;
}


/**
 * Lets go of the RMT and the pixels, after the frame being sent, if any.
 */
void SceneMachineLeds::stop() {
  if (channel_) {
    rmt_tx_wait_all_done(channel_, 100);
    rmt_disable(channel_);
    rmt_del_channel(channel_);
    channel_ = nullptr;
  }
  if (encoder_) {
    rmt_del_encoder(encoder_);
    encoder_ = nullptr;
  }
  free(pixels_);
  pixels_ = nullptr;
  started_ = false;
  failed_ = false;
}


// Whether the strip can take a new frame: the last one has gone, and the
// latch is over.
bool SceneMachineLeds::ready() const {
  return !sending_ && micros() - sentAt_ >= LATCH_MICROS;
}


/**
 * Works out the frame's current from its colors' totals, and dims the
 * whole frame if that's over the limit. Dark pixels draw their 1 mA
 * whatever happens, so only the lit part is dimmed.
 */
void SceneMachineLeds::holdToPowerLimit(uint32_t red, uint32_t green,
                                        uint32_t blue) {
  uint32_t dark = count_ * DARK_MA;
  uint32_t lit = (red * RED_MA + green * GREEN_MA + blue * BLUE_MA) / 255;
  milliamps_ = dark + lit;
  if (powerLimit_ == 0 || milliamps_ <= powerLimit_ || lit == 0) return;

  uint32_t allowed = powerLimit_ > dark ? powerLimit_ - dark : 0;
  uint8_t scale = (uint64_t)allowed * 255 / lit;
  for (uint32_t i = 0; i < (uint32_t)count_ * 3; i++) {
    pixels_[i] = SceneMachineMath::scale8(pixels_[i], scale);
  }
  milliamps_ = dark + lit * scale / 255;
}


void SceneMachineLeds::draw() {
  if (me_ && me_->settingsVersion() != settingsVersion_) readSettings();
  if (pin_ < 0 || frameLength() == 0 || failed_) return;
  if (!started_ && !start()) return;

  // A frame when one is due, or at once after a new state. A strip too
  // long for SM_FRAMES_PER_SECOND just draws as often as it can.
  uint32_t now = millis();
  if (drawn_ && now - frameAt_ < 1000 / SM_FRAMES_PER_SECOND) return;
  if (!ready()) return;
  frameAt_ = now;
  drawn_ = true;

  // A blink flashes white over everything, then the effect comes back.
  bool blinking = me_ && me_->blinking();
  bool lit = blinking && (now / SM_BLINK_FLASH_MS) % 2 == 0;
  if (blinked_ && !blinking) drawn_ = false;
  blinked_ = blinking;

  // Where each pixel is, to the effect: counted from the other end if the
  // strip is reversed, and from the window's start in a longer strip.
  uint16_t total = windowTotal_ ? windowTotal_ : count_;

  // An update coming in: the strip fills as it does, dark blue rising to
  // bright cyan, so nobody switches it off meanwhile.
  float progress = me_ ? me_->updateProgress() : -1;
  uint16_t filled = progress >= 0 ? (uint16_t)(progress * count_ + 0.999f) : 0;
  SceneMachineColor updating(0, progress * 255, 40 + progress * 215);

  uint32_t began = micros();
  layers_.tidy(now);
  uint32_t red = 0;
  uint32_t green = 0;
  uint32_t blue = 0;
  for (uint16_t i = 0; i < count_; i++) {
    uint16_t place = windowStart_ + (reversed_ ? count_ - 1 - i : i);
    SceneMachineColor c;
    if (progress >= 0) {
      if (i < filled) c = updating;
    } else if (lit) {
      c = SceneMachineColor(255, 255, 255);
    } else if (!blinking) {
      c = layers_.draw(now, place, total);
    }
    uint8_t *pixel = pixels_ + i * 3;
    pixel[order_[0]] = c.r;
    pixel[order_[1]] = c.g;
    pixel[order_[2]] = c.b;
    red += c.r;
    green += c.g;
    blue += c.b;
  }
  holdToPowerLimit(red, green, blue);

  rmt_transmit_config_t once = {};
  sending_ = true;
  if (rmt_transmit(channel_, encoder_, pixels_, frameLength() * 3, &once) !=
      ESP_OK) {
    sending_ = false;
  } else {
    shown_ = count_;
  }
  showMicros_ = micros() - began;
}

#endif
