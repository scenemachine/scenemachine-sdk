/**
 * SceneMachineLight.cpp: effects on a PWM light (see SceneMachineLight.h).
 * The math from a color to the channels is SceneMachineLightMath.cpp's;
 * this is the timing, the blink, the glow and the pins.
 */

#include "SceneMachineLight.h"

// The PWM's steps: 0 to 1023.
static const int PWM_RANGE = 1023;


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


void SceneMachineLight::setPowerBudget(float budget) {
  if (budget < 0) budget = 0;
  if (budget > 1) budget = 1;
  setup_.budget = budget;
}


void SceneMachineLight::begin(SceneMachineDevice &me) {
  me_ = &me;
#if defined(ESP8266)
  analogWriteRange(PWM_RANGE);
  analogWriteFreq(frequency_);
#endif
  for (int pin : pins_) {
    if (pin < 0) continue;
    pinMode(pin, OUTPUT);
#if defined(ESP32)
    analogWriteResolution(pin, 10);
    analogWriteFrequency(pin, frequency_);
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
 */
void SceneMachineLight::show(float red, float green, float blue, float cool,
                             float warm) {
  float levels[SM_LIGHT_CHANNELS] = {red, green, blue, cool, warm};
  sceneMachineLightLimit(setup_, levels);
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) {
    levels_[i] = levels[i];
    if (pins_[i] < 0) continue;
    int duty = (int)(levels_[i] * PWM_RANGE + 0.5f);
    analogWrite(pins_[i], inverted_ ? PWM_RANGE - duty : duty);
  }
}
