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
 * Whether a color is a white the white LEDs can show, and if so, its level
 * and the share of it the cool LED takes.
 *
 * A color counts as white if it's close to a mix of the two white LEDs'
 * own colors (each as sceneMachineKelvinToRgb() makes it, as the effects
 * make a state's `'3000K'`), and the mix gives the share directly. Why a
 * mix, and not a search through temperatures? A fade from a warm white to
 * a cool one is exactly such a mix at every step, so it's followed
 * smoothly; a search in 100 K steps made the light jump between about 40
 * set mixes, seen as steps in a slow fade. Whites between the two
 * temperatures are close enough to a mix too. A color that isn't (orange,
 * a flame) goes to red, green and blue.
 */
static bool asWhite(const SceneMachineLightSetup &setup,
                    const SceneMachineColor &c, float &level, float &share) {
  bool hasCool = setup.has[SM_LIGHT_COOL];
  bool hasWarm = setup.has[SM_LIGHT_WARM];
  if (!hasCool && !hasWarm) return false;
  int top = largest(c.r, c.g, c.b);
  if (top == 0) return false;

  SceneMachineColor warm8 = sceneMachineKelvinToRgb(setup.warmKelvin);
  SceneMachineColor cool8 = sceneMachineKelvinToRgb(setup.coolKelvin);
  const float w[3] = {warm8.r / 255.0f, warm8.g / 255.0f, warm8.b / 255.0f};
  const float k[3] = {cool8.r / 255.0f, cool8.g / 255.0f, cool8.b / 255.0f};
  const float t[3] = {c.r / 255.0f, c.g / 255.0f, c.b / 255.0f};

  // The best mix: a of the warm LED's color and b of the cool's, by least
  // squares, neither below 0.
  float ww = 0, kk = 0, wk = 0, wt = 0, kt = 0;
  for (int i = 0; i < 3; i++) {
    ww += w[i] * w[i];
    kk += k[i] * k[i];
    wk += w[i] * k[i];
    wt += w[i] * t[i];
    kt += k[i] * t[i];
  }
  float a = 0;
  float b = 0;
  float det = ww * kk - wk * wk;
  if (hasWarm && hasCool && det > 1e-6f) {
    a = (wt * kk - kt * wk) / det;
    b = (kt * ww - wt * wk) / det;
  }
  if (!hasCool || !hasWarm || det <= 1e-6f || a < 0 || b < 0) {
    // One LED alone: whichever fits better.
    float aOnly = hasWarm ? wt / ww : -1;
    float bOnly = hasCool ? kt / kk : -1;
    float aMiss = 0, bMiss = 0;
    for (int i = 0; i < 3; i++) {
      aMiss += (aOnly * w[i] - t[i]) * (aOnly * w[i] - t[i]);
      bMiss += (bOnly * k[i] - t[i]) * (bOnly * k[i] - t[i]);
    }
    if (hasWarm && (!hasCool || aMiss <= bMiss)) {
      a = aOnly;
      b = 0;
    } else {
      a = 0;
      b = bOnly;
    }
  }
  if (a < 0) a = 0;
  if (b < 0) b = 0;

  // Close enough? Every channel within WHITE_MATCH of 255 at full, less as
  // the color is dimmer, but never less than a step and a half, so the
  // rounding of a dim white doesn't throw it out.
  float tolerance = WHITE_MATCH / 255.0f * (top / 255.0f);
  if (tolerance < 1.5f / 255) tolerance = 1.5f / 255;
  for (int i = 0; i < 3; i++) {
    float miss = a * w[i] + b * k[i] - t[i];
    if (miss > tolerance || miss < -tolerance) return false;
  }
  level = a + b;
  if (level > 1) level = 1;
  share = a + b > 0 ? b / (a + b) : 0;
  return level > 0;
}


void sceneMachineLightWanted(const SceneMachineLightSetup &setup,
                             const SceneMachineColor &color,
                             float out[SM_LIGHT_CHANNELS]) {
  for (int i = 0; i < SM_LIGHT_CHANNELS; i++) out[i] = 0;
  float level = 0;
  float share = 0;
  if (asWhite(setup, color, level, share)) {
    // The curve first, on the white's whole level, then split: split first,
    // and a white between the two LEDs' temperatures came out at less than
    // half the light of one at either end (KAUF's firmware does it this
    // way round too).
    float light = sceneMachineLightCurve(level);
    out[SM_LIGHT_COOL] = light * share;
    out[SM_LIGHT_WARM] = light * (1 - share);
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
    float scale = setup.channelScale[i];
    if (!(scale > 0)) scale = 0;
    if (scale > 1) scale = 1;
    levels[i] = level * scale * limit;
    total += levels[i];
  }
  if (total > budget) {
    float scale = budget / total;
    for (int i = 0; i < SM_LIGHT_CHANNELS; i++) levels[i] *= scale;
  }
}


int sceneMachineLightDuty(float level, int range) {
  if (!(level > 0)) return 0;
  if (level >= 1) return range;
  int duty = (int)(level * range + 0.5f);
  return duty < 1 ? 1 : duty;
}
