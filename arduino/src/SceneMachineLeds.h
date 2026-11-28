/**
 * SceneMachineLeds.h: a strip of addressable LEDs that shows the room's
 * effects, like a flame or a slow throb (docs/EFFECTS.md).
 *
 * The sketch says where the strip is and how long it is, hands over each
 * new state, and calls draw() every loop:
 *
 *   leds.setPin(LED_PIN);
 *   leds.setPixels(3);
 *   ...
 *   if (me.newState()) {
 *     leds.setState(me);
 *   }
 *   leds.draw();
 *
 * Why is the length set when the sketch runs, rather than built in? So one
 * firmware can drive any strip: three pixels in a candle, or a thousand
 * around a room.
 *
 * And why does draw() decide when to draw? So the loop never has to time
 * anything. It draws at most SM_FRAMES_PER_SECOND frames a second, and
 * otherwise returns at once, leaving the rest of the loop for the radio
 * and the sketch.
 *
 * Sending the pixels never holds the loop up either. A strip takes its
 * colors one bit at a time, about 30 microseconds a pixel, so 1000 pixels
 * take 30 ms to send, whatever the chip. Here the ESP32's RMT, a part of the
 * chip made for sending timed pulses, sends them by itself: starting a
 * frame takes about 20 microseconds. (Adafruit NeoPixel, which an earlier
 * version used, waited out the whole 30 ms, and set aside 96 KB of memory
 * to do it. Measured on the original ESP32, the S3 and the C6.) What a
 * frame does cost is working out its colors: for 1000 pixels of flame,
 * about 3 ms on an S3 and 4 ms on a C6.
 */

#pragma once

#include <Arduino.h>
#include <driver/rmt_tx.h>

#include "SceneMachineDevice.h"
#include "SceneMachineEffects.h"

// How often the pixels are drawn, at most.
#define SM_FRAMES_PER_SECOND 30


/**
 * One strip, on one pin.
 *
 * @example
 * SceneMachineLeds leds;
 *
 * void setup() {
 *   leds.setPin(5);
 *   leds.setPixels(3);
 * }
 */
class SceneMachineLeds {
 public:
  ~SceneMachineLeds() { stop(); }

  // The pin the strip's data wire is on.
  void setPin(int pin);

  // How many pixels the strip has.
  void setPixels(uint16_t count);

  /**
   * The order the strip takes its colors in: "grb" for most WS2812 strips,
   * or "rgb". The wrong one shows red as green.
   *
   * @returns false if it isn't one of these
   */
  bool setLayout(const char *layout);

  /**
   * The most current the strip may draw, in milliamps, so a long strip
   * can't ask more of its power supply than it gives: 419 pixels of full
   * white draw 18 to 25 A. A frame that would draw more is dimmed,
   * all of it evenly, until it fits. Leave some headroom: 12000 for a
   * 15 A supply. 0, the default, is no limit.
   *
   * The current is an estimate for 5 V WS2812s, using FastLED's figures:
   * 16 mA for full red, 11 for green, 15 for blue, and 1 for each pixel
   * when dark. The simulator draws the effect as sent, so the two differ
   * only while a strip is being held back.
   */
  void setPowerLimit(uint32_t milliamps) { powerLimit_ = milliamps; }

  /**
   * Starts showing a new state, fading in over the last one if it has
   * `fade`. A state that names an unknown effect is ignored, with a note
   * on Serial.
   */
  void setState(const SceneMachineDevice &me) { setState(me.state()); }
  void setState(const SceneMachineMessage &state);

  // Draws a frame, if one is due. Call it every loop.
  void draw();

  // How long the last frame took to work out and start sending, in
  // microseconds.
  uint32_t lastShowMicros() const { return showMicros_; }

  // About how much current the last frame draws, in milliamps, after any
  // dimming for setPowerLimit().
  uint32_t lastMilliamps() const { return milliamps_; }

 private:
  bool start();
  void stop();
  bool ready() const;
  void holdToPowerLimit(uint32_t red, uint32_t green, uint32_t blue);
  static bool sent(rmt_channel_handle_t channel,
                   const rmt_tx_done_event_data_t *event, void *self);

  SceneMachineLayers layers_;
  int pin_ = -1;
  uint16_t count_ = 0;
  uint8_t order_[3] = {1, 0, 2};  // where red, green and blue go: GRB
  bool started_ = false;
  bool failed_ = false;           // the strip couldn't be set up
  bool drawn_ = false;            // a frame since the last state
  uint32_t frameAt_ = 0;
  uint32_t showMicros_ = 0;
  uint32_t powerLimit_ = 0;       // milliamps; 0 for none
  uint32_t milliamps_ = 0;

  uint8_t *pixels_ = nullptr;     // the bytes for the strip, in its order
  rmt_channel_handle_t channel_ = nullptr;
  rmt_encoder_handle_t encoder_ = nullptr;
  volatile bool sending_ = false;
  volatile uint32_t sentAt_ = 0;  // micros() when the last frame finished
};
