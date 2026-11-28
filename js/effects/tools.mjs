/**
 * tools.mjs: what every effect's file shares, the twin of
 * arduino/src/effects/EffectTools.h: reading a state's settings, and the
 * colors a message can name.
 *
 * Each effect is one file in this folder, named for the effect, and is two
 * functions:
 * - read: the effect's own settings, from a state's values.
 * - draw: one pixel's color, at a moment, before brightness.
 * It exports them as one object, { name, read, draw }, and effects.mjs
 * lists them all. How to add one is at the top of
 * arduino/src/SceneMachineEffects.cpp.
 */

// The most colors in a `colors` list.
export const MAX_COLORS = 8;

// Whites at every 500 K from 1000 K to 10000 K, as red, green and blue.
const KELVIN = [
  [255, 68, 0], [255, 108, 0], [255, 137, 14], [255, 159, 70],
  [255, 177, 110], [255, 193, 141], [255, 206, 166], [255, 218, 187],
  [255, 228, 206], [255, 237, 222], [255, 246, 237], [255, 254, 250],
  [243, 242, 255], [230, 235, 255], [221, 230, 255], [215, 226, 255],
  [210, 223, 255], [205, 220, 255], [202, 218, 255],
];

// A number the way the format writes one (docs/MESSAGE_FORMAT.md).
const NUMBER = /^(?!-0$)-?(0|[1-9]\d*)(\.\d*[1-9])?$/;

export const BLACK = Object.freeze({ r: 0, g: 0, b: 0 });
export const WHITE = Object.freeze({ r: 255, g: 255, b: 255 });


/**
 * A number from a message in thousandths: "0.25" is 250, exactly.
 *
 * @param {string|undefined} text
 * @returns {number|null} null if it isn't a number
 */
export function readThousandths (text) {
  if (text === undefined || !NUMBER.test(text)) return null;
  let i = 0;
  const negative = text[0] === '-';
  if (negative) i++;
  let whole = 0;
  while (i < text.length && text[i] >= '0' && text[i] <= '9') {
    whole = whole * 10 + Number(text[i++]);
    if (whole > 1000000) whole = 1000000;
  }
  let part = 0;
  let digits = 0;
  if (text[i] === '.') {
    i++;
    while (i < text.length && digits < 3) {
      part = part * 10 + Number(text[i++]);
      digits++;
    }
  }
  while (digits++ < 3) part *= 10;
  const out = whole * 1000 + part;
  return negative ? -out : out;
}


// A 0-to-1 level as a byte from 0 to max, rounded; or fallback.
export function readLevel (values, key, max, fallback) {
  let n = readThousandths(values.get(key));
  if (n === null) return fallback;
  n = Math.min(Math.max(n, 0), 1000);
  return Math.floor((n * max + 500) / 1000);
}


// A level in thousandths, held from low to high; or fallback.
export function readMilli (values, key, low, high, fallback) {
  const n = readThousandths(values.get(key));
  if (n === null) return fallback;
  return Math.min(Math.max(n, low), high);
}


// A list's items, at most MAX_COLORS of them.
export function readList (values, key) {
  const text = values.get(key);
  if (text === undefined) return [];
  return text.split(',').slice(0, MAX_COLORS);
}


/**
 * A color from a message: `rrggbb`, or a white like `2700k`.
 *
 * @param {string|undefined} text
 * @returns {{r: number, g: number, b: number}|null} null if neither
 */
export function readColor (text) {
  if (text === undefined) return null;
  if (/^[0-9a-fA-F]{6}$/.test(text)) {
    const n = parseInt(text, 16);
    return { r: n >> 16, g: (n >> 8) & 0xff, b: n & 0xff };
  }
  if (!/^\d{4,5}k$/.test(text)) return null;
  const kelvin = Number(text.slice(0, -1));
  if (kelvin < 1000 || kelvin > 10000) return null;
  return kelvinToRgb(kelvin);
}


/**
 * A white, from 1000 K to 10000 K, as red, green and blue.
 *
 * @param {number} kelvin
 * @returns {{r: number, g: number, b: number}}
 */
export function kelvinToRgb (kelvin) {
  const k = Math.min(Math.max(kelvin, 1000), 10000);
  const step = Math.floor((k - 1000) / 500);
  const into = (k - 1000) % 500;
  if (step === 18) {
    const [r, g, b] = KELVIN[18];
    return { r, g, b };
  }
  const a = KELVIN[step];
  const b = KELVIN[step + 1];
  const mix = i => Math.floor((a[i] * (500 - into) + b[i] * into) / 500);
  return { r: mix(0), g: mix(1), b: mix(2) };
}


// A color from the state's values, or fallback.
export function readColorKey (values, key, fallback) {
  return readColor(values.get(key)) ?? fallback;
}


// The state's `colors` list; an item that isn't a color is black.
export function readColors (values) {
  return readList(values, 'colors').map(item => readColor(item) ?? BLACK);
}
