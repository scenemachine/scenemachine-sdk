/**
 * sparkle.mjs: soft twinkles, and now and then a comet, the twin of
 * arduino/src/effects/sparkle.cpp.
 */

import {
  add, blend, inoise8, random3, scale8_video, scaleVideo,
} from './math.mjs';
import { readColorKey, readLevel } from './tools.mjs';

const SPARKLE_DENSITY = 26;
const SPARKLE_COMETS = 128;
const SPARKLE_SLOT = 1200;
const COMET_SLOT = 4000;
const COMET_LIFE = 1500;
const COMET_STEP = 140;
const COMET_TAIL = 10;


function readSparkle (values, e) {
  e.color = readColorKey(values, 'color', { r: 255, g: 220, b: 180 });
  e.accent = readColorKey(values, 'accent', { r: 4, g: 1, b: 8 });
  e.density = readLevel(values, 'density', 255, SPARKLE_DENSITY);
  e.comets = readLevel(values, 'comets', 255, SPARKLE_COMETS);
}


// A level fading at the old firmware's pace.
function fadeFrom (peak, ms) {
  const lost = Math.floor(ms * 12 / 100);
  return lost >= peak ? 0 : peak - lost;
}


// How bright this pixel's sparkle is now, 0 if none.
function sparkleLevel (e, ms, pixel) {
  const shifted = (ms + random3(pixel, 0, 6) % SPARKLE_SLOT) >>> 0;
  const slot = Math.floor(shifted / SPARKLE_SLOT);
  const at = shifted % SPARKLE_SLOT;
  let level = 0;
  for (let back = 0; back <= 1 && back <= slot; back++) {
    const r = random3(pixel, slot - back, 7);
    if ((r & 0xff) >= e.density) continue;
    const when = (r >>> 8) % SPARKLE_SLOT;
    if (back === 0 && at < when) continue;
    const age = at + back * SPARKLE_SLOT - when;
    if (age > ms) continue;
    level = Math.max(level, fadeFrom(120 + (r >>> 24) % 40, age));
  }
  return level;
}


// One pixel of sparkle: twinkles, and now and then a comet.
function drawSparkle (e, ms, pixel, count) {
  let c = e.accent;
  const level = sparkleLevel(e, ms, pixel);
  if (level > 0) {
    let s = scaleVideo(blend(e.color, e.accent, 60), level);
    const n = inoise8((pixel * 25) & 0xffff, Math.floor(ms / 18) & 0xffff);
    s = scaleVideo(s, 255 - scale8_video(255 - n, 60));
    c = add(c, s);
  }

  const slot = Math.floor(ms / COMET_SLOT);
  const at = ms % COMET_SLOT;
  const r = random3(slot, 0, 8);
  const when = (r >>> 8) % (COMET_SLOT - COMET_LIFE);
  if ((r & 0xff) < e.comets && at >= when && at - when < COMET_LIFE) {
    const age = at - when;
    const where = random3(slot, 1, 8);
    const steps = Math.floor(age / COMET_STEP);
    let head = 0;
    if (count > 1) {
      const loop = 2 * (count - 1);
      const start = where % count;
      const walked = where >>> 31 ? start + steps
        : start + loop - steps % loop;
      head = walked % loop;
      if (head >= count) head = loop - head;
    }
    const distance = Math.abs(pixel - head);
    if (distance < COMET_TAIL) {
      const bright = scale8_video(fadeFrom(180, age),
        255 - Math.floor(255 / COMET_TAIL) * distance);
      c = add(c, scaleVideo(blend(e.color, e.accent, 70), bright));
    }
  }
  return c;
}


export const sparkle = {
  name: 'sparkle', read: readSparkle, draw: drawSparkle,
};
