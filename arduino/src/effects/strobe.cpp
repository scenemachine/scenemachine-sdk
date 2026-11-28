/**
 * strobe.cpp: the whole strip flashing between `color` and `accent`.
 *
 * The shortest effect with settings of its own, so a good one to copy when
 * adding an effect (SceneMachineEffects.cpp says how).
 */

#include "EffectTools.h"

using namespace SceneMachineEffectTools;

static const uint16_t STROBE_RATE = 250;       // 2.5 flashes a second
static const uint16_t STROBE_DUTY = 100;


static void readStrobe(const SceneMachineMessage &state,
                       SceneMachineEffect &e) {
  e.color = readColor(state, "color", WHITE);
  e.accent = readColor(state, "accent", BLACK);
  e.rate = readMilli(state, "rate", 0, 1000, STROBE_RATE);
  e.duty = readMilli(state, "duty", 0, 1000, STROBE_DUTY);
}


/**
 * One pixel of strobe: rate × 10 flashes a second, each lit for `duty` of
 * its beat. Rate 0 never flashes.
 */
static SceneMachineColor drawStrobe(const SceneMachineEffect &e, uint32_t ms,
                                    uint16_t, uint16_t) {
  if (e.rate == 0) return e.accent;
  uint32_t beat = 100000 / e.rate;           // ms
  uint32_t into = ms % beat;
  return into * 1000 < beat * e.duty ? e.color : e.accent;
}


const EffectType SceneMachineEffectTools::strobe = {"strobe", readStrobe,
                                                    drawStrobe};
