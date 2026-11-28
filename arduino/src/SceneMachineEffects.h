/**
 * SceneMachineEffects.h: what an LED device shows, worked out one pixel at
 * a time (docs/EFFECTS.md).
 *
 * A state like `effect=flame&color=ff3300&fade=2000` becomes an effect:
 * the pattern, its colors and levels. A few words:
 * - Effect: one pattern, like flame or stripes, with its settings. Each is
 *   its own file in effects/, and SceneMachineEffects.cpp lists them (and
 *   says how to add one).
 * - Layer: one effect, and when it started. A new state fades in as a new
 *   layer over the ones before, which keep running until it covers them.
 * - Frame: every pixel's color at one moment.
 *
 * Why is every pixel a function of the time and nothing else? So the same
 * moment always looks the same: on a strip drawing 30 frames a second, in
 * the simulator drawing 60, or in a test asking for one frame. Nothing is
 * remembered from one frame to the next, so a slow frame can't make the
 * two drift apart. Effects that look random (lightning, sparkle) get their
 * "random" numbers from the time too, by hashing it (random3()). The
 * JavaScript SDK's simulator is this file's twin (js/effects/), and both
 * are checked against the same frames (docs/test-vectors/effects.json).
 *
 * And why no Arduino here either? So the tests can build it on a computer,
 * like the message parser. SceneMachineLeds.h puts it on real pixels.
 */

#pragma once

#include <stdint.h>

#include "SceneMachineMath.h"
#include "SceneMachineMessage.h"

// How many layers can fade at once. A state arriving when all are busy
// drops the oldest, which snaps away.
#define SM_MAX_LAYERS 3

// The longest fade, in milliseconds.
#define SM_MAX_FADE_MS 60000

// The most colors in a `colors` list: stripes' bands, lightning's palette.
#define SM_MAX_COLORS 8


/**
 * One effect and its settings, read from a state. Levels are bytes here,
 * 0 to 255, turned from the message's 0-to-1 values.
 */
struct SceneMachineEffect {
  // Which effect: its place in the list in SceneMachineEffects.cpp. 0 is
  // off.
  uint8_t kind = 0;

  // The settings. Every effect reads the ones it uses, and leaves the rest
  // as they are here. One that means the same in two effects (rate, say)
  // is shared; an effect with a new kind of setting adds it below.
  SceneMachineColor color;
  SceneMachineColor accent;
  uint8_t brightness = 255;
  uint8_t speed = 0;
  uint8_t depth = 0;
  uint8_t scale = 0;
  uint8_t intensity = 0;
  uint16_t fadeMs = 0;

  // A `colors` list: stripes' bands, or the colors lightning picks from.
  SceneMachineColor colors[SM_MAX_COLORS];
  uint8_t colorCount = 0;

  // Stripes: where each band starts, as written (0 starts means evenly
  // spaced). A start is a pixel, or, if startIsPercent, thousandths of a
  // percent of the strip: 12.5% is 12500.
  uint32_t starts[SM_MAX_COLORS] = {0};
  bool startIsPercent[SM_MAX_COLORS] = {false};
  uint8_t startCount = 0;
  uint8_t soften = 0;           // `blend`: 0 hard edges, 255 smooth
  int16_t scroll = 0;           // thousandths, -1000 to 1000

  // Lightning and strobe.
  uint16_t rate = 0;            // thousandths, 0 to 1000
  uint16_t duty = 0;            // strobe: thousandths of a beat lit
  uint8_t burst = 0;            // lightning: flashes a burst, 0 for 6 to 18

  // Sparkle.
  uint8_t density = 0;
  uint8_t comets = 0;

  /**
   * Reads the effect from a state. A state with no `effect` is off, and a
   * missing setting is the effect's own default.
   *
   * @returns false if `effect` names one this device doesn't know
   */
  bool read(const SceneMachineMessage &state);

  /**
   * One pixel's color.
   *
   * @param ms how long the effect has been running
   * @param pixel which pixel, counting from 0
   * @param count how many pixels there are
   */
  SceneMachineColor draw(uint32_t ms, uint16_t pixel, uint16_t count) const;

  // Whether two effects look the same, whatever their fades.
  bool looksLike(const SceneMachineEffect &other) const;
};


/**
 * The layers an LED device is showing: the newest state on top, fading in
 * over the ones before.
 *
 * @example
 * SceneMachineLayers layers;
 * layers.setState(state, millis());
 * SceneMachineColor c = layers.draw(millis(), 0, 3);
 */
class SceneMachineLayers {
 public:
  /**
   * Starts showing a new state, at the time `now`. A state that looks just
   * like the one showing changes nothing, so the page's repeats don't
   * restart a throb or a flame.
   *
   * @returns false if the state names an effect this device doesn't know;
   *   then nothing changes
   */
  bool setState(const SceneMachineMessage &state, uint32_t now);

  // One pixel's color at the time `now`.
  SceneMachineColor draw(uint32_t now, uint16_t pixel, uint16_t count) const;

  /**
   * Forgets layers that a finished fade covers. Nothing looks any
   * different; it only saves drawing them.
   */
  void tidy(uint32_t now);

  // How many layers there are: 0 before the first state.
  uint8_t layers() const { return count_; }

 private:
  struct Layer {
    SceneMachineEffect effect;
    uint32_t startedAt;
  };

  uint8_t coverage(const Layer &layer, uint32_t now) const;

  Layer layers_[SM_MAX_LAYERS];
  uint8_t count_ = 0;
};


/**
 * A color from a message: `rrggbb`, or a white like `2700k`, mixed from
 * red, green and blue.
 *
 * @returns false if the value is neither
 */
bool sceneMachineReadColor(const SceneMachineValue &value,
                           SceneMachineColor &out);


/**
 * A white, from 1000 K (candlelight orange) to 10000 K (blue sky), as red,
 * green and blue.
 */
SceneMachineColor sceneMachineKelvinToRgb(uint16_t kelvin);
