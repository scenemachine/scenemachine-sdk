/**
 * EffectTools.h: what every effect's file shares. Only the library
 * includes it; a sketch never needs to.
 *
 * Each effect is one file in this folder, named for the effect, and is two
 * functions:
 * - read: the effect's own settings, from a state.
 * - draw: one pixel's color, at a moment.
 *
 * Why one file each? So an effect can be read, changed, or added without
 * wading through the others; and so each lines up with its JavaScript twin,
 * js/effects/, file for file. How to add one is at the top of
 * SceneMachineEffects.cpp, beside the list of them.
 */

#pragma once

#include <stdint.h>

#include "../SceneMachineEffects.h"


namespace SceneMachineEffectTools {

static const SceneMachineColor BLACK(0, 0, 0);
static const SceneMachineColor WHITE(255, 255, 255);


/**
 * One effect: the name a state gives in `effect`, and its two halves.
 */
struct EffectType {
  const char *name;

  /**
   * Reads the effect's own settings from a state into e, each one the
   * effect's default if the state doesn't have it. Every effect's
   * `brightness` and `fade` are read for it, afterwards.
   */
  void (*read)(const SceneMachineMessage &state, SceneMachineEffect &e);

  /**
   * One pixel's color, before brightness. It must be worked out from its
   * arguments alone: nothing kept from one frame to the next, and any
   * "random" numbers from random3() of the time (SceneMachineEffects.h).
   *
   * @param ms how long the effect has been running
   * @param pixel which pixel, counting from 0
   * @param count how many pixels there are
   */
  SceneMachineColor (*draw)(const SceneMachineEffect &e, uint32_t ms,
                            uint16_t pixel, uint16_t count);
};


// The effects, each in its file here, listed in SceneMachineEffects.cpp.
extern const EffectType off;
extern const EffectType solid;
extern const EffectType stripes;
extern const EffectType throb;
extern const EffectType flame;
extern const EffectType lightning;
extern const EffectType strobe;
extern const EffectType sparkle;


/**
 * A number from a message in thousandths: "0.25" is 250. The format
 * writes at most 3 decimals, so this is exact, with no float to round
 * differently on another machine.
 *
 * @returns false if the value isn't a number
 */
bool readThousandths(const SceneMachineValue &value, long &out);


/**
 * A 0-to-1 level from the state, as a byte from 0 to max, rounded; or
 * fallback if the key is missing or isn't a number.
 */
uint8_t readLevel(const SceneMachineMessage &state, const char *key,
                  uint8_t max, uint8_t fallback);


/**
 * A level from the state in thousandths, held from low to high; or
 * fallback if the key is missing or isn't a number.
 */
long readMilli(const SceneMachineMessage &state, const char *key, long low,
               long high, long fallback);


// A color from the state, or fallback.
SceneMachineColor readColor(const SceneMachineMessage &state,
                            const char *key, SceneMachineColor fallback);


// The state's `colors` list, into e.colors; an item that isn't a color is
// black.
void readColors(const SceneMachineMessage &state, SceneMachineEffect &e);

}  // namespace SceneMachineEffectTools
