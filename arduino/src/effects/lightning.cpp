/**
 * lightning.cpp: bursts of flashes along random runs of the strip.
 *
 * It keeps the old firmware's look, but not its code: that remembered
 * things from frame to frame and drew random numbers as it went. Here every
 * flash is worked out from the time alone, with random3().
 */

#include "EffectTools.h"

using namespace SceneMachineMath;
using namespace SceneMachineEffectTools;

// A burst's flashes: the first lit LIGHTNING_ON ms, each next one longer by
// up to LIGHTNING_GROWS, with LIGHTNING_OFF ms dark between them.
static const uint32_t LIGHTNING_ON = 30;
static const uint32_t LIGHTNING_OFF = 30;
static const uint32_t LIGHTNING_GROWS = 10;


static void readLightning(const SceneMachineMessage &state,
                          SceneMachineEffect &e) {
  e.color = readColor(state, "color", WHITE);
  e.accent = readColor(state, "accent", BLACK);
  readColors(state, e);
  e.rate = readMilli(state, "rate", 0, 1000, 1000);
  e.burst = readMilli(state, "burst", 0, 30000, 0) / 1000;
}


/**
 * One pixel of lightning. Time is cut into slots, one burst in each: at
 * rate 1 a slot is 1.5 s, about one burst's length, so they come one after
 * another; at rate 0, 15 s. A burst begins at a random moment in its slot,
 * except the first, which begins at once. Each flash lights a random run of
 * the strip, at full or half brightness, in a color from the palette.
 */
static SceneMachineColor drawLightning(const SceneMachineEffect &e,
                                       uint32_t ms, uint16_t pixel,
                                       uint16_t count) {
  uint32_t slotMs = 1500 + (1000 - e.rate) * 27 / 2;
  uint32_t slot = ms / slotMs;
  uint32_t at = ms % slotMs;
  uint32_t flashes = e.burst ? e.burst : 6 + random3(slot, 0, 1) % 13;

  // How long the burst lasts, to place it in the slot.
  uint32_t length = 0;
  uint32_t grown = 0;
  for (uint32_t k = 0; k < flashes; k++) {
    length += LIGHTNING_ON + grown + LIGHTNING_OFF;
    grown += random3(slot, k, 2) % (LIGHTNING_GROWS + 1);
  }
  uint32_t begins = 0;
  if (slot > 0 && length < slotMs) {
    begins = random3(slot, 0, 3) % (slotMs - length + 1);
  }
  if (at < begins) return e.accent;

  // Which flash is lit now, if any.
  uint32_t t = at - begins;
  grown = 0;
  for (uint32_t k = 0; k < flashes; k++) {
    uint32_t on = LIGHTNING_ON + grown;
    if (t < on) {
      uint32_t a = random3(slot, k, 4);
      uint32_t b = random3(slot, k, 5);
      uint32_t first = a % count;
      uint32_t run = 1 + b % (count - first);
      if (pixel < first || pixel >= first + run) return e.accent;
      SceneMachineColor flash = e.colorCount
          ? e.colors[(b >> 16) % e.colorCount] : e.color;
      return scaleVideo(flash, (a >> 16) & 1 ? 127 : 255);
    }
    t -= on;
    if (t < LIGHTNING_OFF) return e.accent;
    t -= LIGHTNING_OFF;
    grown += random3(slot, k, 2) % (LIGHTNING_GROWS + 1);
  }
  return e.accent;
}


const EffectType SceneMachineEffectTools::lightning = {
    "lightning", readLightning, drawLightning};
