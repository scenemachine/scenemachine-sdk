/**
 * SimulatedLedsPlugin.mjs: LED strips that exist only on the page.
 *
 * A simulated strip is a device like any other: it's in the room's list,
 * has a name, a type and tags, and sm.set() reaches it with the same
 * filters as the real ones. Instead of a radio, it draws on a canvas. So a
 * page can be built and tried with no hardware at all, and a room can mix
 * real strips and simulated ones under the same tags.
 *
 *   const leds = new SimulatedLedsPlugin();
 *   const sm = new SceneMachine({ plugins: [leds] });
 *   sm.loadDevices([{ id: 'sim-1', plugin: 'simulated-leds',
 *     name: 'candle', type: 'led', data: { pixels: 3 } }]);
 *   sm.set({ name: 'candle' }, { effect: 'flame' });
 *   leds.show(sm.device('candle'), canvas);   // draws it, every frame
 *
 * Why should it look exactly like a strip? So what you approve on the
 * screen is what the room shows. It runs the same effects as the Arduino
 * library (js/effects/), from the same message a device would get, and both
 * are checked against the same frames (docs/test-vectors/effects.json).
 *
 * And why doesn't it need a hub? It sends nothing anywhere, so it says
 * static needsHub = false, and the SDK hands it every state even with no
 * hub plugged in.
 */

import { toMessage } from '../internal/message.mjs';
import { Layers } from '../effects/effects.mjs';

// How the screen shows an LED's level: LEDs look brighter to the eye than
// the same number on a screen, so draw() lifts the dim end to match.
const GAMMA = 2.2;

// The narrowest pixel, in screen pixels, before a strip wraps into rows.
const MIN_CELL = 4;

export class SimulatedLedsPlugin {
  static id = 'simulated-leds';
  static refresh = false;
  static needsHub = false;

  #now;
  #strips = new Map();   // device id -> its Layers

  /**
   * @param {object} [options]
   * @param {function(): number} [options.now] the time in milliseconds, for
   *   tests; performance.now() by default
   */
  constructor ({ now = () => performance.now() } = {}) {
    this.#now = now;
  }

  /**
   * Shows a state on some simulated strips, at once. They always "get it",
   * so a confirmed set() confirms every one.
   *
   * @param {null} hub unused: there's no radio
   * @param {object[]} devices the devices the filter matched
   * @param {Object<string, *>} values the state, without fade
   * @param {object} options
   * @returns {Promise<{confirmed: string[]}>}
   */
  async apply (hub, devices, values, { seq, filter, fade }) {
    const withFade = fade ? { ...values, fade } : values;
    const message = toMessage({ seq, filter, values: withFade });
    for (const device of devices) {
      if (!this.#layersFor(device).setState(message, this.time())) {
        throw new TypeError(`"${device.name}" doesn't know the effect ` +
          `"${values.effect}"`);
      }
    }
    return { confirmed: devices.map(d => d.id) };
  }

  // The simulator's clock: milliseconds, wrapping like a board's millis().
  time () {
    return Math.floor(this.#now()) >>> 0;
  }

  /**
   * Every pixel's color, as a device would send it to its LEDs.
   *
   * @param {object} device a device record, like sm.device('candle')
   * @param {number} [ms] the time; now by default
   * @returns {{r: number, g: number, b: number}[]}
   */
  colors (device, ms = this.time()) {
    const layers = this.#layersFor(device);
    const out = [];
    const count = pixelCount(device);
    for (let i = 0; i < count; i++) out.push(layers.draw(ms, i, count));
    return out;
  }

  /**
   * Draws one strip across a canvas, once: one bar per pixel, left to
   * right, or rows of squares when there are too many for one row.
   *
   * @param {object} device
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} [ms] the time; now by default
   */
  draw (device, ctx, ms = this.time()) {
    const { width, height } = ctx.canvas;
    const colors = this.colors(device, ms);
    const { w, h, perRow } = cells(width, height, colors.length);
    const gap = w >= 8 ? 1 : 0;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    colors.forEach((c, i) => {
      const x = Math.round((i % perRow) * w);
      const y = Math.floor(i / perRow) * h;
      const right = Math.round((i % perRow + 1) * w);
      ctx.fillStyle = `rgb(${toScreen(c.r)}, ${toScreen(c.g)}, ` +
        `${toScreen(c.b)})`;
      ctx.fillRect(x + gap, y + gap, right - x - 2 * gap, h - 2 * gap);
    });
  }

  /**
   * Draws a strip on a canvas every frame, until the returned function is
   * called.
   *
   * @param {object} device
   * @param {HTMLCanvasElement} canvas
   * @returns {function(): void} stops drawing
   */
  show (device, canvas) {
    const ctx = canvas.getContext('2d');
    let frame;
    const tick = () => {
      this.draw(device, ctx);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }

  // A strip's layers, made the first time it's needed.
  #layersFor (device) {
    if (!this.#strips.has(device.id)) this.#strips.set(device.id, new Layers());
    return this.#strips.get(device.id);
  }
}


// How many pixels a device record says it has: data.pixels, or 1.
function pixelCount (device) {
  const n = device.data?.pixels;
  return Number.isInteger(n) && n > 0 ? n : 1;
}


// Where each pixel goes: one row of bars as tall as the canvas, like a
// strip, while each gets at least MIN_CELL screen pixels across; past that,
// rows of squares that fill the canvas.
function cells (width, height, count) {
  if (width / count >= MIN_CELL) {
    return { w: width / count, h: height, perRow: count };
  }
  let size = 1;
  for (let s = Math.min(width, height); s > 1; s--) {
    if (Math.ceil(count / Math.floor(width / s)) * s <= height) {
      size = s;
      break;
    }
  }
  return { w: size, h: size, perRow: Math.max(1, Math.floor(width / size)) };
}


// An LED's level, 0 to 255, as the screen should show it.
function toScreen (level) {
  return Math.round(255 * (level / 255) ** (1 / GAMMA));
}
