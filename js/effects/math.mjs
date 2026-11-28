/**
 * math.mjs: the small 8-bit math the effects are made of, the twin of
 * arduino/src/SceneMachineMath.cpp.
 *
 * A level here is a byte: 0 is none, 255 is all. scale8(200, 128) is half
 * of 200; blend8(a, b, 64) is a quarter of the way from a to b.
 *
 * Why does every line look so fussy, with & 0xff and u8()? Because C++
 * keeps a byte in 8 bits, and lets it wrap around: 250 + 10 is 4. A
 * JavaScript number doesn't, so each step here wraps exactly where the C++
 * does. That's what lets the simulator draw the same pixels as a strip,
 * checked against docs/test-vectors/effects.json.
 *
 * These functions began as FastLED's (https://github.com/FastLED/FastLED,
 * MIT license, Copyright (c) 2013 FastLED; the full notice is in
 * arduino/src/SceneMachineMath.h), and keep its names.
 */

// Ken Perlin's permutation table, with the first value repeated at the end.
const P = [
  151, 160, 137, 91, 90, 15, 131, 13, 201, 95, 96, 53, 194, 233, 7, 225,
  140, 36, 103, 30, 69, 142, 8, 99, 37, 240, 21, 10, 23, 190, 6, 148,
  247, 120, 234, 75, 0, 26, 197, 62, 94, 252, 219, 203, 117, 35, 11, 32,
  57, 177, 33, 88, 237, 149, 56, 87, 174, 20, 125, 136, 171, 168, 68, 175,
  74, 165, 71, 134, 139, 48, 27, 166, 77, 146, 158, 231, 83, 111, 229, 122,
  60, 211, 133, 230, 220, 105, 92, 41, 55, 46, 245, 40, 244, 102, 143, 54,
  65, 25, 63, 161, 1, 216, 80, 73, 209, 76, 132, 187, 208, 89, 18, 169,
  200, 196, 135, 130, 116, 188, 159, 86, 164, 100, 109, 198, 173, 186, 3, 64,
  52, 217, 226, 250, 124, 123, 5, 202, 38, 147, 118, 126, 255, 82, 85, 212,
  207, 206, 59, 227, 47, 16, 58, 17, 182, 189, 28, 42, 223, 183, 170, 213,
  119, 248, 152, 2, 44, 154, 163, 70, 221, 153, 101, 155, 167, 43, 172, 9,
  129, 22, 39, 253, 19, 98, 108, 110, 79, 113, 224, 232, 178, 185, 112, 104,
  218, 246, 97, 228, 251, 34, 242, 193, 238, 210, 144, 12, 191, 179, 162, 241,
  81, 51, 145, 235, 249, 14, 239, 107, 49, 192, 214, 31, 181, 199, 106, 157,
  184, 84, 204, 176, 115, 121, 50, 45, 127, 4, 150, 254, 138, 236, 205, 93,
  222, 114, 67, 29, 24, 72, 243, 141, 128, 195, 78, 66, 215, 61, 156, 180,
  151,
];

// sin8_C()'s table: for each quarter of a quarter turn, a start and a slope.
const B_M16 = [0, 49, 49, 41, 90, 27, 117, 10];

// A number as C++'s uint8_t would hold it: 0 to 255, wrapping.
export const u8 = n => n & 0xff;

// A number as C++'s int8_t would hold it: -128 to 127, wrapping.
export const i8 = n => (n << 24) >> 24;


/**
 * i scaled by scale/256: scale8(i, 255) is i, and scale8(i, 0) is 0.
 *
 * @param {number} i 0 to 255
 * @param {number} scale 0 to 255
 * @returns {number}
 */
export function scale8 (i, scale) {
  return (i * (1 + scale)) >> 8;
}


// Like scale8(), but never rounds a lit value down to 0.
export function scale8_video (i, scale) {
  return ((i * scale) >> 8) + (i && scale ? 1 : 0);
}


// i + j, stopping at 255.
export function qadd8 (i, j) {
  return Math.min(i + j, 255);
}


// i - j, stopping at 0.
export function qsub8 (i, j) {
  return Math.max(i - j, 0);
}


// From a toward b: amountOfB 0 is a, and 255 is b.
export function blend8 (a, b, amountOfB) {
  const partial = (((a << 8) | b) + b * amountOfB - a * amountOfB) & 0xffff;
  return partial >> 8;
}


// A sine wave: 0 to 255 for the angle, and 0 to 255 out, 128 in the middle.
export function sin8_C (theta) {
  let offset = theta;
  if (theta & 0x40) offset = u8(255 - offset);
  offset &= 0x3f;

  let secoffset = offset & 0x0f;
  if (theta & 0x40) secoffset++;

  const section = offset >> 4;
  const b = B_M16[section * 2];
  const m16 = B_M16[section * 2 + 1];
  const mx = u8((m16 * secoffset) >> 4);

  let y = i8(mx + b);
  if (theta & 0x80) y = i8(-y);
  y = i8(y + 128);
  return u8(y);
}


// An S-shaped ease, slow at both ends.
export function ease8InOutQuad (i) {
  let j = i;
  if (j & 0x80) j = 255 - j;
  const jj = scale8(j, j);
  let jj2 = u8(jj << 1);
  if (i & 0x80) jj2 = u8(255 - jj2);
  return jj2;
}


/**
 * A sine wave that swings from lowest to highest, beatsPerMinute times a
 * minute.
 *
 * @param {number} beatsPerMinute 0 to 65535 (under 256, whole beats)
 * @param {number} lowest
 * @param {number} highest
 * @param {number} ms the time, in milliseconds, 0 to 4294967295
 * @param {number} [timebase]
 * @param {number} [phaseOffset]
 * @returns {number}
 */
export function beatsin8 (beatsPerMinute, lowest, highest, ms, timebase = 0,
  phaseOffset = 0) {
  let bpm = beatsPerMinute;
  if (bpm < 256) bpm = (bpm << 8) & 0xffff;
  const t = (ms - timebase) >>> 0;
  const beat16 = ((Math.imul(Math.imul(t, bpm), 280) >>> 0) >>> 16) & 0xffff;
  const beat = beat16 >> 8;

  const beatsin = sin8_C(u8(beat + phaseOffset));
  const rangewidth = u8(highest - lowest);
  return u8(lowest + scale8(beatsin, rangewidth));
}


// Halfway between i and j, rounding as FastLED does.
function avg7 (i, j) {
  return i8((i >> 1) + (j >> 1) + (i & 1));
}


// One corner's slope for the 2D noise.
function grad8 (hash, x, y) {
  let u, v;
  if (hash & 4) {
    u = y;
    v = x;
  } else {
    u = x;
    v = y;
  }
  if (hash & 1) u = i8(-u);
  if (hash & 2) v = i8(-v);
  return avg7(u, v);
}


// From a toward b by frac/256, in signed bytes.
function lerp7by8 (a, b, frac) {
  if (b > a) return i8(a + scale8(u8(b - a), frac));
  return i8(a - scale8(u8(a - b), frac));
}


// The 2D noise, -64 to 64.
function inoise8Raw (x, y) {
  const X = x >> 8;
  const Y = y >> 8;

  const A = u8(P[X] + Y);
  const AA = P[A];
  const AB = P[A + 1];
  const B = u8(P[X + 1] + Y);
  const BA = P[B];
  const BB = P[B + 1];

  const u = ease8InOutQuad(x & 0xff);
  const v = ease8InOutQuad(y & 0xff);
  const xx = ((x & 0xff) >> 1) & 0x7f;
  const yy = ((y & 0xff) >> 1) & 0x7f;
  const N = 0x80;

  const X1 = lerp7by8(grad8(P[AA], xx, yy), grad8(P[BA], i8(xx - N), yy), u);
  const X2 = lerp7by8(grad8(P[AB], xx, i8(yy - N)),
    grad8(P[BB], i8(xx - N), i8(yy - N)), u);
  return lerp7by8(X1, X2, v);
}


/**
 * Smooth noise in two dimensions, 0 to 255: close points give close
 * values.
 *
 * @param {number} x 0 to 65535
 * @param {number} y 0 to 65535
 * @returns {number}
 */
export function inoise8 (x, y) {
  const n = u8(i8(inoise8Raw(x, y) + 64));
  return qadd8(n, n);
}


/**
 * One color from a toward b.
 *
 * @param {{r: number, g: number, b: number}} a
 * @param {{r: number, g: number, b: number}} b
 * @param {number} amountOfB 0 to 255
 * @returns {{r: number, g: number, b: number}}
 */
export function blend (a, b, amountOfB) {
  if (amountOfB === 0) return a;
  if (amountOfB === 255) return b;
  return {
    r: blend8(a.r, b.r, amountOfB),
    g: blend8(a.g, b.g, amountOfB),
    b: blend8(a.b, b.b, amountOfB),
  };
}


// A color dimmed toward black: 0 leaves it, and 255 is black.
export function fadeToBlackBy (c, amount) {
  const keep = 255 - amount;
  return { r: scale8(c.r, keep), g: scale8(c.g, keep), b: scale8(c.b, keep) };
}


// A color scaled by scale/256, each lit channel staying lit.
export function scaleVideo (c, scale) {
  return {
    r: scale8_video(c.r, scale),
    g: scale8_video(c.g, scale),
    b: scale8_video(c.b, scale),
  };
}


// Two colors added, each channel stopping at 255.
export function add (a, b) {
  return { r: qadd8(a.r, b.r), g: qadd8(a.g, b.g), b: qadd8(a.b, b.b) };
}

// Not FastLED's, the two below: our own, for effects that look random.


/**
 * A 32-bit number mixed so that it looks random: close inputs give
 * unrelated outputs (Chris Wellons' "lowbias32").
 *
 * @param {number} x 0 to 4294967295
 * @returns {number} 0 to 4294967295
 */
export function hash32 (x) {
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}


/**
 * A random-looking number made from three, the same every time for the
 * same three: random3(slot, flash, 1). The third keeps uses apart.
 *
 * @returns {number} 0 to 4294967295
 */
export function random3 (a, b, c) {
  return hash32((a + hash32((b + hash32((c + 0x9e3779b9) >>> 0)) >>> 0)) >>>
    0);
}
