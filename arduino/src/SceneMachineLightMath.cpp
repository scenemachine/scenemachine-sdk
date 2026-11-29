/**
 * SceneMachineLightMath.cpp: colors to channel levels (see
 * SceneMachineLightMath.h).
 */

#include "SceneMachineLightMath.h"

#include <math.h>
#include <stdlib.h>

#include "SceneMachineEffects.h"

// How close a color must come to a white of some temperature to be shown
// on the white LEDs: the largest difference in any of red, green and blue,
// once both are at the same brightness, out of 255.
static const int WHITE_MATCH = 10;

// How far below the warm white LED's temperature a white still counts as
// one, in kelvin: below that a white looks orange, and orange is a color,
// as in a flame.
static const uint16_t WHITE_BELOW_WARM = 300;

// The eye's curve, a gamma as screens use.
static const float LIGHT_GAMMA = 2.2f;


static int largest(int a, int b, int c) {
  int m = a > b ? a : b;
  return m > c ? m : c;
}


/**
 * How much light a level asks for, by the eye. LEDs give out light in step
 * with their PWM, but the eye sees light on a curve, so without this, half
 * of a channel looks nearly full, and a blend from red to yellow looks
 * yellow almost at once and then lingers there (seen on a bulb: a rainbow
 * seemed to pause at each color). A strip hides it, the blend spread along
 * its length; a bulb changes all at once. With it, `#ff8000` is the orange
 * a screen shows, and `brightness: 0.5` looks half as bright.
 */
float sceneMachineLightCurve(float level) {
  if (level <= 0) return 0;
  if (level >= 1) return 1;
  return powf(level, LIGHT_GAMMA);
}


/**
 * Whether a color is a white the white LEDs can show, and if so, how much
 * of each. A color from a state like `color: '3000K'` comes through the
 * effects as red, green and blue; this finds the temperature it was.
 */
static bool asWhite(const SceneMachineLightSetup &setup,
                    const SceneMachineColor &c, float &cool, float &warm) {
  bool hasCool = setup.has[SM_LIGHT_COOL];
  bool hasWarm = setup.has[SM_LIGHT_WARM];
  if (!hasCool && !hasWarm) return false;
  int top = largest(c.r, c.g, c.b);
  if (top == 0) return false;

  uint16_t lowest = 1000;
  if (hasWarm && setup.warmKelvin > WHITE_BELOW_WARM + 1000) {
    lowest = setup.warmKelvin - WHITE_BELOW_WARM;
  } else if (!hasWarm && setup.coolKelvin > 3000) {
    lowest = setup.coolKelvin - 2000;
  }
  for (uint16_t kelvin = lowest; kelvin <= 10000; kelvin += 100) {
    SceneMachineColor white = sceneMachineKelvinToRgb(kelvin);
    int whiteTop = largest(white.r, white.g, white.b);
    // Both at the same brightness before comparing.
    int dr = abs(c.r * whiteTop - white.r * top) / whiteTop;
    int dg = abs(c.g * whiteTop - white.g * top) / whiteTop;
    int db = abs(c.b * whiteTop - white.b * top) / whiteTop;
    if (largest(dr, dg, db) > WHITE_MATCH) continue;

    // Mixed by mireds (a million over the kelvin), as whites blend.
    float level = top / 255.0f;
    float mired = 1e6f / kelvin;
    float coolMired = 1e6f / setup.coolKelvin;
    float warmMired = 1e6f / setup.warmKelvin;
    float share = (warmMired - mired) / (warmMired - coolMired);
    if (share < 0) share = 0;
    if (share > 1) share = 1;
    if (!hasCool) share = 0;
    if (!hasWarm) share = 1;
    cool = level * share;
    warm = level * (1 - share);
    return true;
  }
  return false;
}


void sceneMachineLightWanted(const SceneMachineLightSetup &setup,
                             const SceneMachineColor &color,
                             float out[SM_LIGHT_CHANNELS]) {
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) out[i] = 0;
  float cool = 0;
  float warm = 0;
  if (asWhite(setup, color, cool, warm)) {
    out[SM_LIGHT_COOL] = sceneMachineLightCurve(cool);
    out[SM_LIGHT_WARM] = sceneMachineLightCurve(warm);
  } else {
    out[SM_LIGHT_RED] = sceneMachineLightCurve(color.r / 255.0f);
    out[SM_LIGHT_GREEN] = sceneMachineLightCurve(color.g / 255.0f);
    out[SM_LIGHT_BLUE] = sceneMachineLightCurve(color.b / 255.0f);
  }
}


/**
 * Why scale, and not cut each channel off at the limit? Cutting off makes
 * every level above the limit the same, so in a blend from green to cyan
 * the color stood still while both were near full: measured, a rainbow
 * paused for a tenth of a second at every cyan, yellow and magenta.
 * Scaling keeps every change, smaller.
 */
void sceneMachineLightLimit(const SceneMachineLightSetup &setup,
                            float levels[SM_LIGHT_CHANNELS]) {
  float limit = setup.channelLimit;
  if (limit < 0) limit = 0;
  if (limit > 1) limit = 1;
  float budget = setup.budget;
  if (budget < 0) budget = 0;
  if (budget > 1) budget = 1;

  float total = 0;
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) {
    float level = levels[i];
    if (!setup.has[i] || !(level > 0)) level = 0;   // NaN too
    if (level > 1) level = 1;
    levels[i] = level * limit;
    total += levels[i];
  }
  if (total > budget) {
    float scale = budget / total;
    for (int i = 0; i < SM_LIGHT_CHANNELS; i++) levels[i] *= scale;
  }
}
