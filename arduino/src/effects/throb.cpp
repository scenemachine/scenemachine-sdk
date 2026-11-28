/**
 * throb.cpp: the whole strip dimming and brightening, like slow breathing.
 * The old candle firmware's throb, unchanged.
 */

#include "EffectTools.h"

using namespace SceneMachineMath;
using namespace SceneMachineEffectTools;

// How each 0-to-1 level maps onto the old firmware's bytes, and the old
// defaults, so a state with no settings looks as it always did.
static const uint8_t THROB_SPEED_MAX = 64;     // beats a minute
static const uint8_t THROB_SPEED = 7;
static const uint8_t THROB_DEPTH = 80;


static void readThrob(const SceneMachineMessage &state,
                      SceneMachineEffect &e) {
  e.color = readColor(state, "color", SceneMachineColor(255, 69, 0));
  e.accent = readColor(state, "accent", BLACK);
  e.speed = readLevel(state, "speed", THROB_SPEED_MAX, THROB_SPEED);
  e.depth = readLevel(state, "depth", 255, THROB_DEPTH);
}


static SceneMachineColor drawThrob(const SceneMachineEffect &e, uint32_t ms,
                                   uint16_t, uint16_t) {
  uint8_t dip = beatsin8(e.speed, 0, e.depth, ms, 0, (ms / 10) & 0xFF);
  SceneMachineColor c = fadeToBlackBy(e.color, dip);
  return blend(c, e.accent, 40);
}


const EffectType SceneMachineEffectTools::throb = {"throb", readThrob,
                                                   drawThrob};
