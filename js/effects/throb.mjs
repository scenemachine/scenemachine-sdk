/**
 * throb.mjs: the whole strip dimming and brightening, the twin of
 * arduino/src/effects/throb.cpp.
 */

import { beatsin8, blend, fadeToBlackBy } from './math.mjs';
import { BLACK, readColorKey, readLevel } from './tools.mjs';

// The old firmware's bytes for each 0-to-1 level, and its defaults.
const THROB_SPEED_MAX = 64;
const THROB_SPEED = 7;
const THROB_DEPTH = 80;


function readThrob (values, e) {
  e.color = readColorKey(values, 'color', { r: 255, g: 69, b: 0 });
  e.accent = readColorKey(values, 'accent', BLACK);
  e.speed = readLevel(values, 'speed', THROB_SPEED_MAX, THROB_SPEED);
  e.depth = readLevel(values, 'depth', 255, THROB_DEPTH);
}


function drawThrob (e, ms) {
  const dip = beatsin8(e.speed, 0, e.depth, ms, 0, Math.floor(ms / 10) & 0xff);
  return blend(fadeToBlackBy(e.color, dip), e.accent, 40);
}


export const throb = { name: 'throb', read: readThrob, draw: drawThrob };
