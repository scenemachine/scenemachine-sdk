/**
 * light_check.cpp: checks the light math (SceneMachineLightMath.cpp), for
 * light_test.py. Prints one line per check, PASS or FAIL, and a count.
 *
 * What it checks, and why:
 * - The limits hold, for any color and any setup: no channel over the
 *   channel limit, the total never over the budget, and nothing on a
 *   channel the light hasn't got. A bulb with every LED at full can burn
 *   out.
 * - No color stands still: a sweep through the rainbow changes the light
 *   at every step. (It once didn't: channels were cut off at the limit, so
 *   near cyan, yellow and magenta the light paused.)
 * - Whites go to the white LEDs, warm and cool mixed to their temperature;
 *   colors, oranges included, go to red, green and blue.
 * - The eye's curve: half a level asks for about a fifth of the light.
 */

#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "../src/SceneMachineEffects.h"
#include "../src/SceneMachineLightMath.h"

static int passed = 0;
static int failed = 0;


static void check(bool ok, const char *what) {
  printf("%s  %s\n", ok ? "PASS" : "FAIL", what);
  if (ok) {
    passed++;
  } else {
    failed++;
  }
}


// A KAUF bulb's setup (examples/SceneMachineKaufBulb).
static SceneMachineLightSetup kauf() {
  SceneMachineLightSetup setup;
  for (bool &has : setup.has) has = true;
  setup.coolKelvin = 6600;
  setup.warmKelvin = 2800;
  setup.channelLimit = 0.8f;
  setup.channelScale[SM_LIGHT_BLUE] = 0.6f;
  setup.budget = 1;
  return setup;
}


// The levels a color gives, after the limits.
static void levelsOf(const SceneMachineLightSetup &setup,
                     SceneMachineColor color, float out[SM_LIGHT_CHANNELS]) {
  sceneMachineLightWanted(setup, color, out);
  sceneMachineLightLimit(setup, out);
}


// A color around the rainbow, at a step of 1530 (6 x 255).
static SceneMachineColor rainbow(int step) {
  int part = step / 255;
  int x = step % 255;
  switch (part) {
    case 0: return SceneMachineColor(255, x, 0);
    case 1: return SceneMachineColor(255 - x, 255, 0);
    case 2: return SceneMachineColor(0, 255, x);
    case 3: return SceneMachineColor(0, 255 - x, 255);
    case 4: return SceneMachineColor(x, 0, 255);
    default: return SceneMachineColor(255, 0, 255 - x);
  }
}


static void limitsHold() {
  srand(7);
  bool ok = true;
  for (int i = 0; i < 50000 && ok; i++) {
    SceneMachineLightSetup setup;
    for (bool &has : setup.has) has = rand() % 4 != 0;
    setup.coolKelvin = 5000 + rand() % 2000;
    setup.warmKelvin = 2000 + rand() % 1500;
    setup.channelLimit = (rand() % 1101) / 1000.0f;   // a little over 1 too
    setup.budget = (rand() % 1101) / 1000.0f;
    for (float &scale : setup.channelScale) scale = (rand() % 1101) / 1000.0f;
    SceneMachineColor color(rand() % 256, rand() % 256, rand() % 256);
    if (rand() % 3 == 0) color = sceneMachineKelvinToRgb(2000 + rand() % 8000);
    float levels[SM_LIGHT_CHANNELS];
    levelsOf(setup, color, levels);
    float limit = setup.channelLimit > 1 ? 1 : setup.channelLimit;
    float budget = setup.budget > 1 ? 1 : setup.budget;
    float total = 0;
    for (int c = 0; c < SM_LIGHT_CHANNELS; c++) {
      if (levels[c] < 0 || levels[c] > limit + 1e-5f) ok = false;
      if (!setup.has[c] && levels[c] != 0) ok = false;
      total += levels[c];
    }
    if (total > budget + 1e-5f) ok = false;
  }
  check(ok, "50000 random colors and setups: limits always hold");

  // Asked for more than full, or nonsense, still within the limits.
  SceneMachineLightSetup setup = kauf();
  float wild[SM_LIGHT_CHANNELS] = {5, -3, NAN, 1e9f, 1};
  sceneMachineLightLimit(setup, wild);
  float total = 0;
  bool each = true;
  for (float level : wild) {
    if (!(level >= 0 && level <= 0.8f + 1e-6f)) each = false;
    total += level;
  }
  check(each && total <= 1 + 1e-5f, "levels over 1, negative or NaN: held");

  float all[SM_LIGHT_CHANNELS] = {1, 1, 1, 1, 1};
  sceneMachineLightLimit(setup, all);
  float sum = 0;
  for (float level : all) sum += level;
  check(fabsf(sum - 1) < 1e-5f && fabsf(all[0] - all[4]) < 1e-6f &&
            all[SM_LIGHT_BLUE] < all[0],
        "every channel asked for full: dimmed evenly to the budget, blue "
        "still lower");
}


static void noColorStandsStill() {
  SceneMachineLightSetup setup = kauf();
  float last[SM_LIGHT_CHANNELS];
  levelsOf(setup, rainbow(0), last);
  int still = 0;
  int at = -1;
  for (int step = 1; step < 1530; step++) {
    float now[SM_LIGHT_CHANNELS];
    levelsOf(setup, rainbow(step), now);
    bool changed = false;
    for (int c = 0; c < SM_LIGHT_CHANNELS; c++) {
      if (fabsf(now[c] - last[c]) > 1e-7f) changed = true;
      last[c] = now[c];
    }
    if (!changed) {
      still++;
      if (at < 0) at = step;
    }
  }
  char what[120];
  snprintf(what, sizeof(what),
           "a rainbow changes the light at every step (%d still, first at "
           "%d)", still, at);
  check(still == 0, what);
}


static void whitesAndColors() {
  SceneMachineLightSetup setup = kauf();
  float levels[SM_LIGHT_CHANNELS];

  bool whitesOnWhites = true;
  float lastShare = -1;
  bool warmerToCooler = true;
  for (int kelvin = 2800; kelvin <= 6600; kelvin += 100) {
    levelsOf(setup, sceneMachineKelvinToRgb(kelvin), levels);
    if (levels[SM_LIGHT_RED] + levels[SM_LIGHT_GREEN] + levels[SM_LIGHT_BLUE]
        > 0) {
      whitesOnWhites = false;
    }
    float whites = levels[SM_LIGHT_COOL] + levels[SM_LIGHT_WARM];
    float share = whites > 0 ? levels[SM_LIGHT_COOL] / whites : -1;
    if (share < lastShare - 1e-4f) warmerToCooler = false;
    lastShare = share;
  }
  check(whitesOnWhites, "whites from 2800 K to 6600 K: white LEDs only");
  check(warmerToCooler, "a cooler white has more cool LED, never less");

  levelsOf(setup, sceneMachineKelvinToRgb(2800), levels);
  check(levels[SM_LIGHT_WARM] > 0.79f && levels[SM_LIGHT_COOL] < 0.01f,
        "2800 K: the warm LED alone, at its limit");

  // As bright in the middle as at either end: the curve on the whole white,
  // then split (it once went the other way round, and a 4000 K white was
  // less than half as bright as 2800 K).
  float least = 2;
  float most = 0;
  for (int kelvin = 2800; kelvin <= 6600; kelvin += 100) {
    levelsOf(setup, sceneMachineKelvinToRgb(kelvin), levels);
    float whites = levels[SM_LIGHT_COOL] + levels[SM_LIGHT_WARM];
    if (whites < least) least = whites;
    if (whites > most) most = whites;
  }
  char what[120];
  snprintf(what, sizeof(what),
           "whites at full, 2800 K to 6600 K: the same light (%.3f to %.3f)",
           least, most);
  check(most - least < 0.05f, what);
  levelsOf(setup, sceneMachineKelvinToRgb(6600), levels);
  check(levels[SM_LIGHT_COOL] > 0.7f && levels[SM_LIGHT_WARM] < 0.1f,
        "6600 K: (nearly) the cool LED alone");

  const SceneMachineColor colors[] = {
    SceneMachineColor(255, 0, 0), SceneMachineColor(255, 128, 0),
    SceneMachineColor(255, 120, 20), SceneMachineColor(0, 255, 0),
    SceneMachineColor(80, 0, 255), sceneMachineKelvinToRgb(1800),
  };
  bool colorsOnColor = true;
  for (const SceneMachineColor &color : colors) {
    levelsOf(setup, color, levels);
    if (levels[SM_LIGHT_COOL] + levels[SM_LIGHT_WARM] > 0) {
      colorsOnColor = false;
    }
  }
  check(colorsOnColor,
        "colors (red, oranges, a flame's, green, violet, 1800 K) on red, "
        "green and blue only");

  SceneMachineLightSetup rgbOnly = kauf();
  rgbOnly.has[SM_LIGHT_COOL] = false;
  rgbOnly.has[SM_LIGHT_WARM] = false;
  levelsOf(rgbOnly, sceneMachineKelvinToRgb(3000), levels);
  check(levels[SM_LIGHT_RED] > 0 && levels[SM_LIGHT_COOL] == 0 &&
            levels[SM_LIGHT_WARM] == 0,
        "a light with no white LEDs shows a white on red, green and blue");

  levelsOf(setup, SceneMachineColor(0, 0, 0), levels);
  bool dark = true;
  for (float level : levels) dark = dark && level == 0;
  check(dark, "black: every channel off");
}


/**
 * A fade from the warm white to the cool one, as the layers make it (an
 * 8-bit blend of the two colors, a step at a time): white LEDs only all the
 * way, and the cool share moving in small steps, never jumping (it once
 * moved in about 40 jumps, seen on a bulb as steps in a slow fade).
 */
static void whiteFades() {
  SceneMachineLightSetup setup = kauf();
  const float dims[] = {1.0f, 0.3f};
  for (float dim : dims) {
    SceneMachineColor warm = sceneMachineKelvinToRgb(2800);
    SceneMachineColor cool = sceneMachineKelvinToRgb(6600);
    warm = SceneMachineColor(warm.r * dim, warm.g * dim, warm.b * dim);
    cool = SceneMachineColor(cool.r * dim, cool.g * dim, cool.b * dim);
    bool whitesOnly = true;
    float lastShare = -1;
    float biggestJump = 0;
    for (int step = 0; step <= 255; step++) {
      float levels[SM_LIGHT_CHANNELS];
      levelsOf(setup, SceneMachineMath::blend(warm, cool, step), levels);
      if (levels[SM_LIGHT_RED] + levels[SM_LIGHT_GREEN] +
              levels[SM_LIGHT_BLUE] > 0) {
        whitesOnly = false;
      }
      float whites = levels[SM_LIGHT_COOL] + levels[SM_LIGHT_WARM];
      float share = whites > 0 ? levels[SM_LIGHT_COOL] / whites : 0;
      if (lastShare >= 0 && fabsf(share - lastShare) > biggestJump) {
        biggestJump = fabsf(share - lastShare);
      }
      lastShare = share;
    }
    // The steps a dim fade can make are coarser: its 8-bit colors have
    // fewer values between the two whites (about 50 at 30%), so allow one
    // of those, and no more.
    char what[140];
    snprintf(what, sizeof(what),
             "a fade from warm to cool white at %.0f%%: white LEDs only (%s), "
             "the mix moving smoothly (biggest step %.3f)", dim * 100,
             whitesOnly ? "yes" : "no", biggestJump);
    check(whitesOnly && biggestJump < 0.015f / dim, what);
  }
}


static void blueAndDuty() {
  SceneMachineLightSetup setup = kauf();
  float levels[SM_LIGHT_CHANNELS];
  levelsOf(setup, SceneMachineColor(0, 0, 255), levels);
  check(fabsf(levels[SM_LIGHT_BLUE] - 0.48f) < 1e-4f,
        "full blue on a KAUF bulb: 0.48 (0.6 of the 0.8 limit)");

  bool lit = true;
  for (int i = 1; i <= 255; i++) {
    float level = sceneMachineLightCurve(i / 255.0f) * 0.8f;
    if (sceneMachineLightDuty(level, 4000) < 1) lit = false;
  }
  check(lit, "every lit level, however dim, lights at least one PWM step");
  check(sceneMachineLightDuty(0, 4000) == 0 &&
            sceneMachineLightDuty(1, 4000) == 4000 &&
            sceneMachineLightDuty(0.5f, 4000) == 2000,
        "duties: 0 is off, full is the whole range, half is half");
}


static void theCurve() {
  check(sceneMachineLightCurve(0) == 0 && sceneMachineLightCurve(1) == 1,
        "the curve: 0 is 0, full is full");
  float half = sceneMachineLightCurve(0.5f);
  check(half > 0.20f && half < 0.23f, "the curve: half a level, a fifth");
  bool rises = true;
  for (int i = 1; i <= 255; i++) {
    if (sceneMachineLightCurve(i / 255.0f) <=
        sceneMachineLightCurve((i - 1) / 255.0f)) {
      rises = false;
    }
  }
  check(rises, "the curve: every step up gives more light");
}


int main() {
  limitsHold();
  noColorStandsStill();
  whitesAndColors();
  whiteFades();
  blueAndDuty();
  theCurve();
  printf("%d of %d passed\n", passed, passed + failed);
  return failed ? 1 : 0;
}
