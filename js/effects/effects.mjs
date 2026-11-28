/**
 * effects.mjs: what an LED device shows, worked out one pixel at a time:
 * the list of effects, and the layers that fade between them. The twin of
 * arduino/src/SceneMachineEffects.cpp (docs/EFFECTS.md).
 *
 * A state's message, like `effect=flame&color=ff3300&fade=2000`, becomes an
 * effect: the pattern, its colors and levels. A few words:
 * - Effect: one pattern, like flame or stripes, with its settings. Each is
 *   its own file in this folder, the twin of one in arduino/src/effects/.
 * - Layer: one effect, and when it started. A new state fades in as a new
 *   layer over the ones before, which keep running until it covers them.
 *
 * Why read the message's text, rather than the values a page passed to
 * sm.set()? Because that text is exactly what a device gets. Reading it
 * the same way, down to rounding 0.3333 to the 0.333 that was sent, is what
 * lets the simulator draw the pixels a strip draws, checked against
 * docs/test-vectors/effects.json.
 *
 * Adding an effect: the steps are at the top of
 * arduino/src/SceneMachineEffects.cpp. Here, that's a file of its own
 * (strobe.mjs is a short one to copy), a line in EFFECTS below, and any new
 * setting in readEffect()'s defaults and in looksLike().
 */

import { blend, scale8 } from './math.mjs';
import { BLACK, readLevel, readThousandths } from './tools.mjs';
import { off } from './off.mjs';
import { solid } from './solid.mjs';
import { stripes } from './stripes.mjs';
import { throb } from './throb.mjs';
import { flame } from './flame.mjs';
import { lightning } from './lightning.mjs';
import { strobe } from './strobe.mjs';
import { sparkle } from './sparkle.mjs';

export { MAX_COLORS, kelvinToRgb, readColor } from './tools.mjs';

// How many layers can fade at once, as on a device.
export const MAX_LAYERS = 3;

// The longest fade, in milliseconds.
export const MAX_FADE_MS = 60000;

// Every effect, by the name a state gives it. A state with no `effect` is
// off.
const EFFECTS = new Map([off, solid, stripes, throb, flame, lightning, strobe,
  sparkle].map(type => [type.name, type]));


/**
 * A message's keys and values, as the text a device reads: no numbers
 * turned into numbers, no colors given a #.
 *
 * @param {string} message
 * @returns {Map<string, string>}
 */
export function readMessage (message) {
  const values = new Map();
  if (message === '') return values;
  for (const part of message.split('&')) {
    const at = part.indexOf('=');
    const key = part.slice(0, at);
    if (!values.has(key)) values.set(key, part.slice(at + 1));
  }
  return values;
}


/**
 * Reads the effect from a state's message. A state with no `effect` is
 * off, and a missing setting is the effect's own default.
 *
 * @param {Map<string, string>} values from readMessage()
 * @returns {object|null} the effect, or null for one this doesn't know
 */
export function readEffect (values) {
  const type = EFFECTS.get(values.get('effect') ?? 'off');
  if (!type) return null;
  // Every setting, as an effect that doesn't read it leaves it.
  const e = {
    kind: type.name, color: BLACK, accent: BLACK, brightness: 255,
    speed: 0, depth: 0, scale: 0, intensity: 0, fadeMs: 0,
    colors: [], starts: [], soften: 0, scroll: 0, rate: 0, duty: 0,
    burst: 0, density: 0, comets: 0,
  };
  type.read(values, e);
  e.brightness = readLevel(values, 'brightness', 255, 255);

  let fade = readThousandths(values.get('fade'));
  fade = fade === null ? 0 : Math.trunc(fade / 1000);
  e.fadeMs = Math.min(Math.max(fade, 0), MAX_FADE_MS);
  return e;
}


/**
 * One pixel's color.
 *
 * @param {object} e an effect, from readEffect()
 * @param {number} ms how long it has been running, 0 to 4294967295
 * @param {number} pixel which pixel, counting from 0
 * @param {number} count how many pixels there are
 * @returns {{r: number, g: number, b: number}}
 */
export function drawEffect (e, ms, pixel, count) {
  const c = EFFECTS.get(e.kind).draw(e, ms, pixel, count);
  return {
    r: scale8(c.r, e.brightness),
    g: scale8(c.g, e.brightness),
    b: scale8(c.b, e.brightness),
  };
}


// Whether two effects look the same, whatever their fades.
function looksLike (a, b) {
  const same = (x, y) => x.r === y.r && x.g === y.g && x.b === y.b;
  const keys = ['kind', 'brightness', 'speed', 'depth', 'scale', 'intensity',
    'soften', 'scroll', 'rate', 'duty', 'burst', 'density', 'comets'];
  return keys.every(key => a[key] === b[key]) && same(a.color, b.color) &&
    same(a.accent, b.accent) && a.colors.length === b.colors.length &&
    a.colors.every((c, i) => same(c, b.colors[i])) &&
    a.starts.length === b.starts.length &&
    a.starts.every((p, i) => p.value === b.starts[i].value &&
      p.percent === b.starts[i].percent);
}


/**
 * The layers an LED device is showing: the newest state on top, fading in
 * over the ones before. Times are milliseconds on a clock like millis(),
 * 0 to 4294967295, wrapping.
 *
 * @example
 * const layers = new Layers();
 * layers.setState('effect=flame', now);
 * const color = layers.draw(now, 0, 3);
 */
export class Layers {
  #layers = [];   // [{effect, startedAt}], the oldest first

  /**
   * Starts showing a new state. One that looks just like the state showing
   * changes nothing.
   *
   * @param {string} message
   * @param {number} now
   * @returns {boolean} false if it names an effect this doesn't know
   */
  setState (message, now) {
    const effect = readEffect(readMessage(message));
    if (!effect) return false;
    this.tidy(now);
    const top = this.#layers.at(-1);
    if (top && looksLike(top.effect, effect)) return true;
    if (this.#layers.length === MAX_LAYERS) this.#layers.shift();
    this.#layers.push({ effect, startedAt: now >>> 0 });
    this.tidy(now);
    return true;
  }

  /**
   * One pixel's color at the time `now`.
   *
   * @param {number} now
   * @param {number} pixel
   * @param {number} count how many pixels there are
   * @returns {{r: number, g: number, b: number}}
   */
  draw (now, pixel, count) {
    let c = BLACK;
    this.#layers.forEach((layer, i) => {
      const top = drawEffect(layer.effect, (now - layer.startedAt) >>> 0,
        pixel, count);
      c = i === 0 ? top : blend(c, top, coverage(layer, now));
    });
    return c;
  }

  // Forgets layers that a finished fade covers; nothing looks different.
  tidy (now) {
    for (let i = this.#layers.length - 1; i >= 1; i--) {
      if (coverage(this.#layers[i], now) === 255) {
        this.#layers.splice(0, i);
        return;
      }
    }
  }

  // How many layers there are: 0 before the first state.
  get count () {
    return this.#layers.length;
  }
}


// How much of what's below a layer covers, 0 to 255, over its fade.
function coverage (layer, now) {
  const ms = (now - layer.startedAt) >>> 0;
  if (ms >= layer.effect.fadeMs) return 255;
  return Math.floor(ms * 255 / layer.effect.fadeMs);
}
