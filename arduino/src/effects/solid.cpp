/**
 * solid.cpp: every pixel one color, white unless the state says.
 */

#include "EffectTools.h"

using namespace SceneMachineEffectTools;


static void readSolid(const SceneMachineMessage &state,
                      SceneMachineEffect &e) {
  e.color = readColor(state, "color", WHITE);
}


static SceneMachineColor drawSolid(const SceneMachineEffect &e, uint32_t,
                                   uint16_t, uint16_t) {
  return e.color;
}


const EffectType SceneMachineEffectTools::solid = {"solid", readSolid,
                                                   drawSolid};
