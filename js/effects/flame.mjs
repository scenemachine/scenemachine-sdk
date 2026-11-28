/**
 * flame.mjs: a flickering fire, the twin of arduino/src/effects/flame.cpp.
 */

import { blend, inoise8, qsub8, scale8_video } from './math.mjs';
import { WHITE, readColorKey, readLevel } from './tools.mjs';

// The old firmware's bytes for each 0-to-1 level, and its defaults.
const FLAME_SPEED_MAX = 30;
const FLAME_SPEED = 3;
const FLAME_SCALE_MAX = 40;
const FLAME_SCALE = 10;
const FLAME_INTENSITY = 220;


function readFlame (values, e) {
  e.color = readColorKey(values, 'color', { r: 255, g: 120, b: 20 });
  e.accent = readColorKey(values, 'accent', { r: 10, g: 0, b: 0 });
  e.speed = readLevel(values, 'speed', FLAME_SPEED_MAX, FLAME_SPEED);
  e.scale = readLevel(values, 'scale', FLAME_SCALE_MAX, FLAME_SCALE);
  e.intensity = readLevel(values, 'intensity', 255, FLAME_INTENSITY);
}


// The flame's heat, 0 to 255, as a color from accent (cool) to color (hot).
function heatToColor (e, heat) {
  let ramp = qsub8(heat, 10);
  ramp = scale8_video(ramp, ramp);
  const c = blend(e.accent, e.color, ramp);
  return heat > 200 ? blend(c, WHITE, 40) : c;
}


function drawFlame (e, ms, pixel) {
  // Time is the noise's second dimension, so the pattern rolls on.
  const t = Math.floor((Math.imul(ms, e.speed) >>> 0) / 10) & 0xffff;
  const n = inoise8((pixel * e.scale) & 0xffff, t);
  return heatToColor(e, scale8_video(n, e.intensity));
}


export const flame = { name: 'flame', read: readFlame, draw: drawFlame };
