/**
 * solid.mjs: every pixel one color, the twin of
 * arduino/src/effects/solid.cpp.
 */

import { WHITE, readColorKey } from './tools.mjs';


function readSolid (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
}


function drawSolid (e) {
  return e.color;
}


export const solid = { name: 'solid', read: readSolid, draw: drawSolid };
