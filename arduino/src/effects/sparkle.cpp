/**
 * sparkle.cpp: soft twinkles over a dark background, and now and then a
 * comet bouncing along the strip.
 *
 * It keeps the old firmware's look, but not its code: that remembered
 * things from frame to frame and drew random numbers as it went. Here every
 * twinkle is worked out from the time alone, with random3().
 */

#include "EffectTools.h"

using namespace SceneMachineMath;
using namespace SceneMachineEffectTools;

static const uint8_t SPARKLE_DENSITY = 26;     // 0.1
static const uint8_t SPARKLE_COMETS = 128;     // 0.5

// A sparkle fades out over about this long: each pixel may sparkle once in
// each slot this long.
static const uint32_t SPARKLE_SLOT = 1200;

// A comet: at most one in each COMET_SLOT, fading out over COMET_LIFE,
// moving a pixel each COMET_STEP, with a tail COMET_TAIL long.
static const uint32_t COMET_SLOT = 4000;
static const uint32_t COMET_LIFE = 1500;
static const uint32_t COMET_STEP = 140;
static const uint32_t COMET_TAIL = 10;


static void readSparkle(const SceneMachineMessage &state,
                        SceneMachineEffect &e) {
  e.color = readColor(state, "color", SceneMachineColor(255, 220, 180));
  e.accent = readColor(state, "accent", SceneMachineColor(4, 1, 8));
  e.density = readLevel(state, "density", 255, SPARKLE_DENSITY);
  e.comets = readLevel(state, "comets", 255, SPARKLE_COMETS);
}


// A level fading at the old firmware's pace: 4 a frame at 30 a second.
static uint8_t fadeFrom(uint8_t peak, uint32_t ms) {
  uint32_t lost = ms * 12 / 100;
  return lost >= peak ? 0 : peak - lost;
}


// How bright this pixel's sparkle is now, 0 if none.
static uint8_t sparkleLevel(const SceneMachineEffect &e, uint32_t ms,
                            uint16_t pixel) {
  // Each pixel's slots are offset, so they don't all turn over together.
  uint32_t shifted = ms + random3(pixel, 0, 6) % SPARKLE_SLOT;
  uint32_t slot = shifted / SPARKLE_SLOT;
  uint32_t at = shifted % SPARKLE_SLOT;
  uint8_t level = 0;
  // This slot's sparkle, and the last one's, which may still be fading.
  for (uint32_t back = 0; back <= 1 && back <= slot; back++) {
    uint32_t r = random3(pixel, slot - back, 7);
    if ((r & 0xFF) >= e.density) continue;
    uint32_t when = (r >> 8) % SPARKLE_SLOT;
    if (back == 0 && at < when) continue;
    uint32_t age = at + back * SPARKLE_SLOT - when;
    if (age > ms) continue;                  // before the effect began
    uint8_t lit = fadeFrom(120 + (r >> 24) % 40, age);
    if (lit > level) level = lit;
  }
  return level;
}


/**
 * One pixel of sparkle: soft twinkles over `accent`, each fading out, and
 * now and then a comet bouncing along the strip, as the old firmware drew
 * them.
 */
static SceneMachineColor drawSparkle(const SceneMachineEffect &e,
                                     uint32_t ms, uint16_t pixel,
                                     uint16_t count) {
  SceneMachineColor c = e.accent;
  uint8_t level = sparkleLevel(e, ms, pixel);
  if (level > 0) {
    SceneMachineColor s = scaleVideo(blend(e.color, e.accent, 60), level);
    uint8_t n = inoise8(pixel * 25, ms / 18);
    s = scaleVideo(s, 255 - scale8_video(255 - n, 60));   // a gentle twinkle
    c = add(c, s);
  }

  uint32_t slot = ms / COMET_SLOT;
  uint32_t at = ms % COMET_SLOT;
  uint32_t r = random3(slot, 0, 8);
  uint32_t when = (r >> 8) % (COMET_SLOT - COMET_LIFE);
  if ((r & 0xFF) < e.comets && at >= when && at - when < COMET_LIFE) {
    uint32_t age = at - when;
    uint32_t where = random3(slot, 1, 8);
    uint32_t steps = age / COMET_STEP;
    uint32_t head = 0;
    if (count > 1) {
      // Bouncing off the ends: a walk round a loop twice the strip long.
      uint32_t loop = 2 * (count - 1);
      uint32_t start = where % count;
      uint32_t walked = (where >> 31) ? start + steps
                                      : start + loop - steps % loop;
      head = walked % loop;
      if (head >= count) head = loop - head;
    }
    uint32_t distance = pixel > head ? pixel - head : head - pixel;
    if (distance < COMET_TAIL) {
      uint8_t bright = scale8_video(fadeFrom(180, age),
                                    255 - (255 / COMET_TAIL) * distance);
      c = add(c, scaleVideo(blend(e.color, e.accent, 70), bright));
    }
  }
  return c;
}


const EffectType SceneMachineEffectTools::sparkle = {"sparkle", readSparkle,
                                                     drawSparkle};
