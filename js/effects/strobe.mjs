/**
 * strobe.mjs: the whole strip flashing between `color` and `accent`, the
 * twin of arduino/src/effects/strobe.cpp. A good one to copy when adding
 * an effect.
 */

import { BLACK, WHITE, readColorKey, readMilli } from './tools.mjs';

const STROBE_RATE = 250;
const STROBE_DUTY = 100;


function readStrobe (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
  e.accent = readColorKey(values, 'accent', BLACK);
  e.rate = readMilli(values, 'rate', 0, 1000, STROBE_RATE);
  e.duty = readMilli(values, 'duty', 0, 1000, STROBE_DUTY);
}


// One pixel of strobe: rate × 10 flashes a second, lit for duty of each.
function drawStrobe (e, ms) {
  if (e.rate === 0) return e.accent;
  const beat = Math.floor(100000 / e.rate);
  return (ms % beat) * 1000 < beat * e.duty ? e.color : e.accent;
}


export const strobe = { name: 'strobe', read: readStrobe, draw: drawStrobe };
