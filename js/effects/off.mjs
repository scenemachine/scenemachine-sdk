/**
 * off.mjs: every pixel dark, the twin of arduino/src/effects/off.cpp. A
 * state with no `effect` is off too.
 */

import { BLACK } from './tools.mjs';


function readOff () {}


function drawOff () {
  return BLACK;
}


export const off = { name: 'off', read: readOff, draw: drawOff };
