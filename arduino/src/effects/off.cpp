/**
 * off.cpp: every pixel dark. A state with no `effect` is off too.
 */

#include "EffectTools.h"

using namespace SceneMachineEffectTools;


static void readOff(const SceneMachineMessage &, SceneMachineEffect &) {}


static SceneMachineColor drawOff(const SceneMachineEffect &, uint32_t,
                                 uint16_t, uint16_t) {
  return BLACK;
}


const EffectType SceneMachineEffectTools::off = {"off", readOff, drawOff};
