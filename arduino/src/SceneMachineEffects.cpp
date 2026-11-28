/**
 * SceneMachineEffects.cpp: the list of effects, and the layers that fade
 * between them (docs/EFFECTS.md). Each effect is its own file in effects/,
 * and js/effects/ draws the same pixels.
 *
 * To add an effect, say `bubbles`:
 * 1. Copy effects/strobe.cpp, a short one, to effects/bubbles.cpp. Rename
 *    its functions, its defaults and its EffectType, and give the type the
 *    name a state will use: "bubbles".
 * 2. Declare it in effects/EffectTools.h, and add it to EFFECTS below.
 * 3. Its settings: reuse one of SceneMachineEffect's (SceneMachineEffects.h)
 *    where it means the same thing, like `speed` or `rate`. A new one is
 *    added there, and compared in looksLike() below, so a state that
 *    changes only it isn't taken for a repeat.
 * 4. Draw it from the time alone: no memory from one frame to the next,
 *    and random3() of the time for anything that looks random. That is
 *    what lets the simulator show the very same pixels.
 * 5. Its JavaScript twin: js/effects/bubbles.mjs, copied from strobe.mjs
 *    and added to the list in js/effects/effects.mjs, with looksLike()
 *    there too. Keep its math step for step with the C++, wraps and all.
 * 6. Add cases for it to docs/test-vectors/effects.json, with no pixels,
 *    and run `python3 arduino/tests/effects_test.py --write`: that fills
 *    in what the C++ draws. Look the frames over, then run
 *    `node js/tests/run.mjs`, which must agree with every one.
 * 7. Describe it, with its settings and defaults, in docs/EFFECTS.md, and
 *    give it a button in examples/03-hello-leds/.
 */

#include "SceneMachineEffects.h"

#include "effects/EffectTools.h"

using namespace SceneMachineMath;
using namespace SceneMachineEffectTools;

// Every effect, by the name a state gives it. off stays first: a state
// with no `effect` is off, and kind 0.
static const EffectType *const EFFECTS[] = {
  &SceneMachineEffectTools::off,
  &SceneMachineEffectTools::solid,
  &SceneMachineEffectTools::stripes,
  &SceneMachineEffectTools::throb,
  &SceneMachineEffectTools::flame,
  &SceneMachineEffectTools::lightning,
  &SceneMachineEffectTools::strobe,
  &SceneMachineEffectTools::sparkle,
};

static const uint8_t EFFECT_COUNT = sizeof(EFFECTS) / sizeof(EFFECTS[0]);


bool SceneMachineEffect::read(const SceneMachineMessage &state) {
  SceneMachineValue name = state["effect"];
  uint8_t found = 0;
  if (name.exists()) {
    while (found < EFFECT_COUNT && !name.is(EFFECTS[found]->name)) found++;
    if (found == EFFECT_COUNT) return false;
  }
  SceneMachineEffect e;
  e.kind = found;
  EFFECTS[found]->read(state, e);
  e.brightness = readLevel(state, "brightness", 255, 255);

  long fade = 0;
  if (readThousandths(state["fade"], fade)) fade /= 1000;
  if (fade < 0) fade = 0;
  if (fade > SM_MAX_FADE_MS) fade = SM_MAX_FADE_MS;
  e.fadeMs = fade;

  *this = e;
  return true;
}


SceneMachineColor SceneMachineEffect::draw(uint32_t ms, uint16_t pixel,
                                           uint16_t count) const {
  SceneMachineColor c = EFFECTS[kind]->draw(*this, ms, pixel, count);
  return SceneMachineColor(scale8(c.r, brightness), scale8(c.g, brightness),
                           scale8(c.b, brightness));
}


bool SceneMachineEffect::looksLike(const SceneMachineEffect &o) const {
  if (kind != o.kind || color != o.color || accent != o.accent ||
      brightness != o.brightness || speed != o.speed || depth != o.depth ||
      scale != o.scale || intensity != o.intensity ||
      colorCount != o.colorCount || startCount != o.startCount ||
      soften != o.soften || scroll != o.scroll || rate != o.rate ||
      duty != o.duty || burst != o.burst || density != o.density ||
      comets != o.comets) {
    return false;
  }
  for (uint8_t i = 0; i < colorCount; i++) {
    if (colors[i] != o.colors[i]) return false;
  }
  for (uint8_t i = 0; i < startCount; i++) {
    if (starts[i] != o.starts[i] ||
        startIsPercent[i] != o.startIsPercent[i]) {
      return false;
    }
  }
  return true;
}


bool SceneMachineLayers::setState(const SceneMachineMessage &state,
                                  uint32_t now) {
  SceneMachineEffect effect;
  if (!effect.read(state)) return false;
  tidy(now);
  if (count_ > 0 && layers_[count_ - 1].effect.looksLike(effect)) {
    return true;
  }
  if (count_ == SM_MAX_LAYERS) {
    for (uint8_t i = 1; i < count_; i++) layers_[i - 1] = layers_[i];
    count_--;
  }
  layers_[count_].effect = effect;
  layers_[count_].startedAt = now;
  count_++;
  tidy(now);
  return true;
}


/**
 * How much of what's below a layer covers, 0 to 255: it grows from 0 to
 * 255 over the layer's fade.
 */
uint8_t SceneMachineLayers::coverage(const Layer &layer, uint32_t now) const {
  uint32_t ms = now - layer.startedAt;
  if (ms >= layer.effect.fadeMs) return 255;
  return ms * 255 / layer.effect.fadeMs;
}


SceneMachineColor SceneMachineLayers::draw(uint32_t now, uint16_t pixel,
                                           uint16_t count) const {
  SceneMachineColor c;
  for (uint8_t i = 0; i < count_; i++) {
    const Layer &layer = layers_[i];
    SceneMachineColor top =
        layer.effect.draw(now - layer.startedAt, pixel, count);
    c = i == 0 ? top : blend(c, top, coverage(layer, now));
  }
  return c;
}


void SceneMachineLayers::tidy(uint32_t now) {
  for (uint8_t i = count_; i-- > 1;) {
    if (coverage(layers_[i], now) == 255) {
      for (uint8_t j = i; j < count_; j++) layers_[j - i] = layers_[j];
      count_ -= i;
      return;
    }
  }
}
