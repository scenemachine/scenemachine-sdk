/**
 * lightning.mjs: bursts of flashes along random runs of the strip, the twin
 * of arduino/src/effects/lightning.cpp.
 */

import { random3, scaleVideo } from './math.mjs';
import { BLACK, WHITE, readColorKey, readColors, readMilli } from './tools.mjs';

const LIGHTNING_ON = 30;
const LIGHTNING_OFF = 30;
const LIGHTNING_GROWS = 10;


function readLightning (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
  e.accent = readColorKey(values, 'accent', BLACK);
  e.colors = readColors(values);
  e.rate = readMilli(values, 'rate', 0, 1000, 1000);
  e.burst = Math.floor(readMilli(values, 'burst', 0, 30000, 0) / 1000);
}


// One pixel of lightning (lightning.cpp says how it works).
function drawLightning (e, ms, pixel, count) {
  const slotMs = 1500 + Math.floor((1000 - e.rate) * 27 / 2);
  const slot = Math.floor(ms / slotMs);
  const at = ms % slotMs;
  const flashes = e.burst || 6 + random3(slot, 0, 1) % 13;

  let length = 0;
  let grown = 0;
  for (let k = 0; k < flashes; k++) {
    length += LIGHTNING_ON + grown + LIGHTNING_OFF;
    grown += random3(slot, k, 2) % (LIGHTNING_GROWS + 1);
  }
  let begins = 0;
  if (slot > 0 && length < slotMs) {
    begins = random3(slot, 0, 3) % (slotMs - length + 1);
  }
  if (at < begins) return e.accent;

  let t = at - begins;
  grown = 0;
  for (let k = 0; k < flashes; k++) {
    const on = LIGHTNING_ON + grown;
    if (t < on) {
      const a = random3(slot, k, 4);
      const b = random3(slot, k, 5);
      const first = a % count;
      const run = 1 + b % (count - first);
      if (pixel < first || pixel >= first + run) return e.accent;
      let flash = e.color;
      if (e.colors.length) flash = e.colors[(b >>> 16) % e.colors.length];
      return scaleVideo(flash, (a >>> 16) & 1 ? 127 : 255);
    }
    t -= on;
    if (t < LIGHTNING_OFF) return e.accent;
    t -= LIGHTNING_OFF;
    grown += random3(slot, k, 2) % (LIGHTNING_GROWS + 1);
  }
  return e.accent;
}


export const lightning = {
  name: 'lightning', read: readLightning, draw: drawLightning,
};
