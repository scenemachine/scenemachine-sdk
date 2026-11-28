/**
 * flame.cpp: a flickering fire, each pixel's heat rolling along on noise.
 * The old candle firmware's flame, unchanged.
 */

#include "EffectTools.h"

using namespace SceneMachineMath;
using namespace SceneMachineEffectTools;

// How each 0-to-1 level maps onto the old firmware's bytes, and the old
// defaults, so a state with no settings looks as it always did.
static const uint8_t FLAME_SPEED_MAX = 30;
static const uint8_t FLAME_SPEED = 3;
static const uint8_t FLAME_SCALE_MAX = 40;
static const uint8_t FLAME_SCALE = 10;
static const uint8_t FLAME_INTENSITY = 220;


static void readFlame(const SceneMachineMessage &state,
                      SceneMachineEffect &e) {
  e.color = readColor(state, "color", SceneMachineColor(255, 120, 20));
  e.accent = readColor(state, "accent", SceneMachineColor(10, 0, 0));
  e.speed = readLevel(state, "speed", FLAME_SPEED_MAX, FLAME_SPEED);
  e.scale = readLevel(state, "scale", FLAME_SCALE_MAX, FLAME_SCALE);
  e.intensity = readLevel(state, "intensity", 255, FLAME_INTENSITY);
}


// The flame's heat, 0 to 255, as a color from accent (cool) to color (hot).
static SceneMachineColor heatToColor(const SceneMachineEffect &e,
                                     uint8_t heat) {
  uint8_t ramp = qsub8(heat, 10);        // cut very low noise
  ramp = scale8_video(ramp, ramp);       // a square-ish curve
  SceneMachineColor c = blend(e.accent, e.color, ramp);
  if (heat > 200) c = blend(c, WHITE, 40);
  return c;
}


static SceneMachineColor drawFlame(const SceneMachineEffect &e, uint32_t ms,
                                   uint16_t pixel, uint16_t) {
  // Time is the noise's second dimension, so the pattern rolls on.
  uint16_t t = (uint32_t)(ms * (uint32_t)e.speed) / 10;
  uint8_t n = inoise8(pixel * (uint16_t)e.scale, t);
  return heatToColor(e, scale8_video(n, e.intensity));
}


const EffectType SceneMachineEffectTools::flame = {"flame", readFlame,
                                                   drawFlame};
