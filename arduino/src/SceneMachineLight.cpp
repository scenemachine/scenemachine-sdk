/**
 * SceneMachineLight.cpp: effects on a PWM light (see SceneMachineLight.h).
 */

#include "SceneMachineLight.h"

// The PWM's steps: 0 to 1023.
static const int PWM_RANGE = 1023;

// How close a color must come to a white of some temperature to be shown
// on the white LEDs: the largest difference in any of red, green and
// blue, once both are at the same brightness, out of 255.
static const int WHITE_MATCH = 10;

// The eye's curve, for toLight().
static const float LIGHT_GAMMA = 2.2f;

// How far below the warm white LED's temperature a white still counts as
// one, in kelvin.
static const uint16_t WHITE_BELOW_WARM = 300;


void SceneMachineLight::setPins(int red, int green, int blue, int coolWhite,
                                int warmWhite) {
  pins_[0] = red;
  pins_[1] = green;
  pins_[2] = blue;
  pins_[3] = coolWhite;
  pins_[4] = warmWhite;
}


void SceneMachineLight::setWhites(uint16_t coolKelvin, uint16_t warmKelvin) {
  coolKelvin_ = coolKelvin;
  warmKelvin_ = warmKelvin;
}


void SceneMachineLight::setChannelLimit(float limit) {
  if (limit < 0) limit = 0;
  if (limit > 1) limit = 1;
  channelLimit_ = limit;
}


void SceneMachineLight::setPowerBudget(float budget) {
  if (budget < 0) budget = 0;
  if (budget > 1) budget = 1;
  budget_ = budget;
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


/**
 * Whether a color is a white, of some temperature between the light's
 * two whites or near them, and if so, how much of each white LED shows
 * it. A color from a state like `color: '3000K'` comes through the effects
 * as red, green and blue; this finds the temperature it was.
 */
bool SceneMachineLight::asWhite(const SceneMachineColor &c, float &cool,
                                float &warm) const {
  if (pins_[3] < 0 && pins_[4] < 0) return false;
  int top = max(c.r, max(c.g, c.b));
  if (top == 0) return false;
  // Only whites the white LEDs can make, near enough: below the warm one's
  // temperature, a white looks orange, and orange is a color, as in a flame.
  uint16_t lowest = warmKelvin_ > WHITE_BELOW_WARM + 1000
                        ? warmKelvin_ - WHITE_BELOW_WARM
                        : 1000;
  if (pins_[4] < 0) lowest = coolKelvin_ > 2000 ? coolKelvin_ - 2000 : 1000;
  for (uint16_t kelvin = lowest; kelvin <= 10000; kelvin += 100) {
    SceneMachineColor white = sceneMachineKelvinToRgb(kelvin);
    int whiteTop = max(white.r, max(white.g, white.b));
    // Both at the same brightness before comparing.
    int dr = abs(c.r * whiteTop - white.r * top) / whiteTop;
    int dg = abs(c.g * whiteTop - white.g * top) / whiteTop;
    int db = abs(c.b * whiteTop - white.b * top) / whiteTop;
    if (max(dr, max(dg, db)) > WHITE_MATCH) continue;

    // Mixed by mireds (a million over the kelvin), as whites blend.
    float level = top / 255.0f;
    float mired = 1e6f / kelvin;
    float coolMired = 1e6f / coolKelvin_;
    float warmMired = 1e6f / warmKelvin_;
    float share = (warmMired - mired) / (warmMired - coolMired);
    if (share < 0) share = 0;
    if (share > 1) share = 1;
    if (pins_[3] < 0) share = 0;
    if (pins_[4] < 0) share = 1;
    cool = level * share;
    warm = level * (1 - share);
    return true;
  }
  return false;
}


void SceneMachineLight::draw() {
  uint32_t now = millis();
  if (now - frameAt_ < 1000 / SM_LIGHT_FRAMES_PER_SECOND) return;
  frameAt_ = now;

  // A blink flashes the whites (or white mixed from color) at full budget.
  if (me_ && me_->blinking()) {
    float on = (now / 250) % 2 == 0 ? 1 : 0;
    if (pins_[3] >= 0 || pins_[4] >= 0) {
      show(0, 0, 0, on, on);
    } else {
      show(on, on, on, 0, 0);
    }
    return;
  }
  if (!hasState_) return;          // the power-up glow stays

  layers_.tidy(now);
  SceneMachineColor c = layers_.draw(now, 0, 1);
  float cool = 0;
  float warm = 0;
  if (asWhite(c, cool, warm)) {
    show(0, 0, 0, toLight(cool), toLight(warm));
  } else {
    show(toLight(c.r / 255.0f), toLight(c.g / 255.0f),
         toLight(c.b / 255.0f), 0, 0);
  }
}


/**
 * How much light a level of a color asks for, by the eye: a gamma of 2.2,
 * as screens use. LEDs give out light in step with their PWM, but the eye
 * sees light on a curve, so without this, half of a channel looks nearly
 * full, and a blend from red to yellow looks yellow almost at once and
 * then lingers there (seen on a bulb: a rainbow seemed to pause at each
 * color). A strip hides it, the blend spread along its length; a bulb
 * changes all at once. With it, `#ff8000` is the orange a screen shows,
 * and `brightness: 0.5` looks half as bright.
 */
float SceneMachineLight::toLight(float level) {
  if (level <= 0) return 0;
  return powf(level, LIGHT_GAMMA);
}


/**
 * Sets the pins, after the limits: every channel scaled down to
 * channelLimit_, and all of them together no more than budget_, dimmed
 * evenly if they would be.
 *
 * Why scale, and not cut each channel off at the limit? Cutting off makes
 * every level above the limit the same, so in a blend from green to cyan
 * the color stood still while both were near full: measured, a rainbow
 * paused for a tenth of a second at every cyan, yellow and magenta.
 * Scaling keeps every change, smaller.
 */
void SceneMachineLight::show(float red, float green, float blue, float cool,
                             float warm) {
  float wanted[5] = {red, green, blue, cool, warm};
  float total = 0;
  for (int i = 0; i < 5; i++) {
    if (pins_[i] < 0) wanted[i] = 0;
    if (wanted[i] < 0) wanted[i] = 0;
    if (wanted[i] > 1) wanted[i] = 1;
    wanted[i] *= channelLimit_;
    total += wanted[i];
  }
  float scale = total > budget_ ? budget_ / total : 1;
  for (int i = 0; i < 5; i++) {
    levels_[i] = wanted[i] * scale;
    if (pins_[i] < 0) continue;
    int duty = (int)(levels_[i] * PWM_RANGE + 0.5f);
    analogWrite(pins_[i], inverted_ ? PWM_RANGE - duty : duty);
  }
}
