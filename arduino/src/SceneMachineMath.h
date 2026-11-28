/**
 * SceneMachineMath.h: the small, fast 8-bit math the effects are made of.
 *
 * A level here is a byte: 0 is none, 255 is all. scale8(200, 128) is half
 * of 200; blend8(a, b, 64) is a quarter of the way from a to b. sin8_C() and
 * inoise8() make the waves and the flicker.
 *
 * Why copy these from FastLED instead of using it? Two reasons. The
 * simulator in the JavaScript SDK has to draw exactly what a strip shows,
 * so every function here has a twin in js/effects/math.mjs, and both are
 * checked against the same frames (docs/test-vectors/effects.json): that
 * only works if we own the code on both sides. And it keeps FastLED out of
 * a sketch, so the strip can be any length, set when the sketch runs
 * rather than when it's compiled, and sent by the ESP32's own RMT
 * (SceneMachineLeds.h).
 *
 * The functions keep FastLED's names and behave exactly as FastLED 3.10's
 * plain C versions do (with its "fixed" scaling and blending, the
 * default), so effects written for FastLED move over unchanged.
 *
 * Copied from FastLED (https://github.com/FastLED/FastLED), under its MIT
 * license:
 *
 *   Copyright (c) 2013 FastLED
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a
 *   copy of this software and associated documentation files (the
 *   "Software"), to deal in the Software without restriction, including
 *   without limitation the rights to use, copy, modify, merge, publish,
 *   distribute, sublicense, and/or sell copies of the Software, and to
 *   permit persons to whom the Software is furnished to do so, subject to
 *   the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included
 *   in all copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
 *   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 *   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 *   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 *   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 *   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
 *   SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

#pragma once

#include <stdint.h>


/**
 * One pixel's color: red, green and blue, 0 to 255 each.
 */
struct SceneMachineColor {
  uint8_t r = 0;
  uint8_t g = 0;
  uint8_t b = 0;

  SceneMachineColor() {}
  SceneMachineColor(uint8_t red, uint8_t green, uint8_t blue)
      : r(red), g(green), b(blue) {}

  // From 0xRRGGBB, as SceneMachineValue::toColor() gives it.
  static SceneMachineColor fromHex(uint32_t rgb) {
    return SceneMachineColor(rgb >> 16, rgb >> 8, rgb);
  }

  bool operator==(const SceneMachineColor &o) const {
    return r == o.r && g == o.g && b == o.b;
  }
  bool operator!=(const SceneMachineColor &o) const { return !(*this == o); }
};


namespace SceneMachineMath {

// i scaled by scale/256: scale8(i, 255) is i, and scale8(i, 0) is 0.
uint8_t scale8(uint8_t i, uint8_t scale);

// Like scale8(), but never rounds a lit value down to 0.
uint8_t scale8_video(uint8_t i, uint8_t scale);

// i + j, stopping at 255.
uint8_t qadd8(uint8_t i, uint8_t j);

// i - j, stopping at 0.
uint8_t qsub8(uint8_t i, uint8_t j);

// From a toward b: amountOfB 0 is a, and 255 is b.
uint8_t blend8(uint8_t a, uint8_t b, uint8_t amountOfB);

// A sine wave: 0 to 255 for the angle, and 0 to 255 out, 128 in the middle.
// FastLED calls it sin8, a macro for sin8_C; this keeps the real name, so a
// sketch can include FastLED too.
uint8_t sin8_C(uint8_t theta);

// An S-shaped ease, slow at both ends.
uint8_t ease8InOutQuad(uint8_t i);

/**
 * A sine wave that swings from lowest to highest, beats_per_minute times a
 * minute. FastLED reads the clock itself; here the caller says the time.
 *
 * @param ms the time, in milliseconds
 */
uint8_t beatsin8(uint16_t beats_per_minute, uint8_t lowest, uint8_t highest,
                 uint32_t ms, uint32_t timebase = 0, uint8_t phase_offset = 0);

/**
 * Smooth noise in two dimensions, 0 to 255 (mostly 16 to 240): close points
 * give close values. Moving y with the time makes it flicker like flame.
 */
uint8_t inoise8(uint16_t x, uint16_t y);

// One color from a toward b, as blend8() does it for each channel.
SceneMachineColor blend(const SceneMachineColor &a,
                        const SceneMachineColor &b, uint8_t amountOfB);

// A color dimmed toward black: 0 leaves it, and 255 is black.
SceneMachineColor fadeToBlackBy(const SceneMachineColor &c, uint8_t amount);

// A color scaled by scale/256, each lit channel staying lit, as FastLED's
// nscale8_video() does.
SceneMachineColor scaleVideo(const SceneMachineColor &c, uint8_t scale);

// Two colors added, each channel stopping at 255, as FastLED's += does.
SceneMachineColor add(const SceneMachineColor &a, const SceneMachineColor &b);

// Not FastLED's, the two below: our own, for effects that look random.

/**
 * A 32-bit number mixed so that it looks random: close inputs give
 * unrelated outputs (Chris Wellons' "lowbias32").
 */
uint32_t hash32(uint32_t x);

/**
 * A random-looking number made from three: random3(slot, flash, 1) is the
 * same every time for that slot and flash, so an effect that looks random
 * is still a function of the time, the same on a strip and in the
 * simulator. The third number keeps different uses apart.
 */
uint32_t random3(uint32_t a, uint32_t b, uint32_t c);

}  // namespace SceneMachineMath
