/**
 * SceneMachineLight.cpp: effects on a PWM light (see SceneMachineLight.h).
 * The math from a color to the channels is SceneMachineLightMath.cpp's;
 * this is the timing, the blink, the glow and the pins.
 */

#include "SceneMachineLight.h"

// The PWM's finest steps, at most: on an ESP8266, a step per microsecond
// of the period (4000 at 250 Hz), the core's own resolution, so the dim end
// of a fade is smooth; on an ESP32, 12 bits.
static const int MAX_RANGE = 10000;


void SceneMachineLight::setPins(int red, int green, int blue, int coolWhite,
                                int warmWhite) {
  pins_[SM_LIGHT_RED] = red;
  pins_[SM_LIGHT_GREEN] = green;
  pins_[SM_LIGHT_BLUE] = blue;
  pins_[SM_LIGHT_COOL] = coolWhite;
  pins_[SM_LIGHT_WARM] = warmWhite;
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) setup_.has[i] = pins_[i] >= 0;
}


void SceneMachineLight::setWhites(uint16_t coolKelvin, uint16_t warmKelvin) {
  setup_.coolKelvin = coolKelvin;
  setup_.warmKelvin = warmKelvin;
}


void SceneMachineLight::setChannelLimit(float limit) {
  if (limit < 0) limit = 0;
  if (limit > 1) limit = 1;
  setup_.channelLimit = limit;
}


void SceneMachineLight::setChannelScale(uint8_t channel, float scale) {
  if (channel >= SM_LIGHT_CHANNELS) return;
  if (scale < 0) scale = 0;
  if (scale > 1) scale = 1;
  setup_.channelScale[channel] = scale;
}


void SceneMachineLight::setPowerBudget(float budget) {
  if (budget < 0) budget = 0;
  if (budget > 1) budget = 1;
  setup_.budget = budget;
}


void SceneMachineLight::begin(SceneMachineDevice &me) {
  me_ = &me;
#if defined(ESP8266)
  // The core's phase-locked PWM, as KAUF's firmware uses: a new duty
  // takes effect without analogWrite() waiting for the period to end,
  // which the default one does.
  enablePhaseLockedWaveform();
  range_ = 1000000UL / (frequency_ ? frequency_ : 1000);
  if (range_ > MAX_RANGE) range_ = MAX_RANGE;
  if (range_ < 255) range_ = 255;
  analogWriteRange(range_);
  analogWriteFreq(frequency_);
#else
  range_ = 4095;
#endif
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) {
    duties_[i] = -1;
    if (pins_[i] < 0) continue;
    pinMode(pins_[i], OUTPUT);
#if defined(ESP32)
    analogWriteResolution(pins_[i], 12);
    analogWriteFrequency(pins_[i], frequency_);
#endif
  }
  show(SM_LIGHT_GLOW_RED / 255.0f, SM_LIGHT_GLOW_GREEN / 255.0f,
       SM_LIGHT_GLOW_BLUE / 255.0f, 0, 0);
}


void SceneMachineLight::setState(const SceneMachineMessage &state) {
  if (!layers_.setState(state, millis())) {
    Serial.printf("# Unknown effect: %s\n", state["effect"].text());
    return;
  }
  hasState_ = true;
  frameAt_ = millis() - 1000;      // draw at once
}


void SceneMachineLight::draw() {
  uint32_t now = millis();
  if (now - frameAt_ < 1000 / SM_LIGHT_FRAMES_PER_SECOND) return;
  frameAt_ = now;

  // Switched on quickly again, counting towards the five that reset it: a
  // traffic light, so a person counting sees each one count. Red at the
  // second, orange at the third, yellow at the fourth, each fading in, and
  // held until the count would clear (the fifth throbs green, in the
  // sketch's rescue mode).
  if (me_ && !countShown_) {
    countShown_ = true;
    countAt_ = now;
    count_ = me_->switchOns();
  }
  if (count_ >= 2 && now - countAt_ < SM_RESET_WINDOW_MS) {
    static const float COLORS[3][3] = {
      {1, 0, 0},                    // 2: red
      {1, 0.25f, 0},                // 3: orange
      {1, 0.8f, 0},                 // 4: yellow
    };
    const float *color = COLORS[count_ < 4 ? count_ - 2 : 2];
    float in = (now - countAt_) / (float)SM_LIGHT_COUNT_FADE_MS;
    if (in > 1) in = 1;
    show(color[0] * in, color[1] * in, color[2] * in, 0, 0);
    return;
  }
  if (count_ >= 2) {
    count_ = 0;
    if (!hasState_) {
      show(SM_LIGHT_GLOW_RED / 255.0f, SM_LIGHT_GLOW_GREEN / 255.0f,
           SM_LIGHT_GLOW_BLUE / 255.0f, 0, 0);
    }
  }

  // An update coming in: dark blue rising to bright cyan as it does, so
  // nobody switches it off meanwhile.
  float progress = me_ ? me_->updateProgress() : -1;
  if (progress >= 0) {
    show(0, progress, 0.15f + 0.85f * progress, 0, 0);
    return;
  }

  // A blink flashes the whites (or white mixed from color) at full budget.
  if (me_ && me_->blinking()) {
    float on = (now / 250) % 2 == 0 ? 1 : 0;
    if (setup_.has[SM_LIGHT_COOL] || setup_.has[SM_LIGHT_WARM]) {
      show(0, 0, 0, on, on);
    } else {
      show(on, on, on, 0, 0);
    }
    return;
  }
  if (!hasState_) return;          // the power-up glow stays

  layers_.tidy(now);
  float wanted[SM_LIGHT_CHANNELS];
  sceneMachineLightWanted(setup_, layers_.draw(now, 0, 1), wanted);
  show(wanted[SM_LIGHT_RED], wanted[SM_LIGHT_GREEN], wanted[SM_LIGHT_BLUE],
       wanted[SM_LIGHT_COOL], wanted[SM_LIGHT_WARM]);
}


/**
 * Sets the pins, after the light's limits (sceneMachineLightLimit()).
 *
 * Only a pin whose duty changed is written: on an ESP8266, analogWrite()
 * waits for the start of the PWM's next period (up to 4 ms at 250 Hz)
 * before it returns, and writing all five 50 times a second kept loop()
 * waiting much of the time, the radio's inbox with it.
 */
void SceneMachineLight::show(float red, float green, float blue, float cool,
                             float warm) {
  float levels[SM_LIGHT_CHANNELS] = {red, green, blue, cool, warm};
  sceneMachineLightLimit(setup_, levels);
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) {
    levels_[i] = levels[i];
    if (pins_[i] < 0) continue;
    int duty = sceneMachineLightDuty(levels_[i], range_);
    if (duty == duties_[i]) continue;
    duties_[i] = duty;
    analogWrite(pins_[i], inverted_ ? range_ - duty : duty);
  }
}
