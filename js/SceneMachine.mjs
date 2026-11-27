/**
 * SceneMachine.mjs: the one class a page creates.
 *
 * A SceneMachine is one room: one hub (the board on USB) and the devices it
 * reaches. You tell devices what to look like with set(), using a filter to
 * pick them ({ tags: ['odd'] }) and values to describe the look. The SDK
 * delivers it, repeats it, and keeps it fresh. The full guide: js/README.md.
 *
 * Why does this class do so little itself? Its real work lives in
 * js/internal/Room.mjs, which tests can run with a pretend hub and clock.
 * This class only builds the real ones and passes each call through, so what
 * a page sees stays small and tidy, with nothing in it meant only for tests.
 * Some methods belong to later milestones (ROADMAP.md) and say so if called.
 *
 * @example
 * const sm = new SceneMachine();
 * sm.loadDevices(savedList);
 * sm.set({ type: 'strip' }, { effect: 'flame', color: '#ff3300' });
 */

import { Room } from './internal/Room.mjs';
import { realClock } from './internal/clock.mjs';
import { SceneMachinePlugin } from './plugins/SceneMachinePlugin.mjs';

export class SceneMachine {
  #room;

  /**
   * @param {object} [options]
   * @param {object[]} [options.plugins] extra plugins (Govee, KAUF, yours);
   *   Scene Machine's own devices are always included
   * @param {number} [options.refreshMs] how often latest states are re-sent,
   *   default 1000; 0 turns refresh off
   * @param {number} [options.statusMs] how often to ask devices for status
   *   (from a later milestone)
   * @param {string} [options.firmwareManifest] the firmware list's URL
   *   (from a later milestone)
   */
  constructor ({ plugins = [], refreshMs = 1000 } = {}) {
    this.#room = new Room({
      clock: realClock,
      plugins: [new SceneMachinePlugin(), ...plugins],
      refreshMs,
    });
  }

  /**
   * Starts calling fn when an event happens: "hub-changed",
   * "device-changed", "devices-changed", "device-event" or "error".
   *
   * @param {string} event
   * @param {function(object): void} fn
   */
  on (event, fn) {
    this.#room.on(event, fn);
  }

  /**
   * Stops calling fn for an event.
   *
   * @param {string} event
   * @param {function(object): void} fn
   */
  off (event, fn) {
    this.#room.off(event, fn);
  }

  /**
   * Replaces the device list with the records your page saved.
   *
   * @param {object[]} records
   */
  loadDevices (records) {
    this.#room.loadDevices(records);
  }

  // Copies of every device record, live fields included.
  get devices () {
    return this.#room.devices;
  }

  /**
   * One device record, by name.
   *
   * @param {string} name
   * @returns {object|undefined}
   */
  device (name) {
    return this.#room.device(name);
  }

  /**
   * Tells the devices a filter picks what to look like. Fire and forget: it
   * goes out at once and is kept fresh until the next set() for them.
   *
   * @example
   * sm.set({ tags: ['odd'] }, { effect: 'flame', fade: 200 });
   * sm.set({}, { effect: 'solid', color: '2700K', brightness: 0.2 });
   *
   * @param {{name?: string, type?: string, tags?: string[]}} filter
   * @param {Object<string, *>} values
   */
  set (filter, values) {
    this.#room.set(filter, values);
  }

  /**
   * As set(), then waits until every device says it got it.
   *
   * @example
   * try {
   *   await sm.setConfirmed({ name: 'vault-lock' }, { locked: false });
   * } catch (error) {
   *   console.log('No answer from', error.missing);
   * }
   *
   * @param {{name?: string, type?: string, tags?: string[]}} filter
   * @param {Object<string, *>} values
   * @param {{timeoutMs?: number}} [options] default 2000
   * @returns {Promise<{confirmed: string[]}>}
   * @throws {Error} with .missing: the names that never answered
   */
  setConfirmed (filter, values, options) {
    return this.#room.setConfirmed(filter, values, options);
  }

  /**
   * Waits ms milliseconds, for timing the steps of an animation.
   *
   * @example
   * sm.set({ type: 'strip' }, { effect: 'solid', color: '#ffffff' });
   * await sm.sleep(400);
   * sm.set({ type: 'strip' },
   *   { effect: 'solid', color: '#200030', fade: 1000 });
   *
   * @param {number} ms
   * @returns {Promise<void>}
   */
  sleep (ms) {
    return this.#room.sleep(ms);
  }

  // Whether a hub is connected. Always false until milestone 4.
  get connected () {
    return false;
  }

  // The hub's own report. Always null until milestone 4.
  get hub () {
    return null;
  }

  // Not built yet: milestone 4 (the USB link).
  static support () {
    throw notYet('support', 4);
  }

  async connect () { throw notYet('connect', 4); }
  async disconnect () { throw notYet('disconnect', 4); }
  async setHubIdentity () { throw notYet('setHubIdentity', 6); }
  async discover () { throw notYet('discover', 6); }
  async identify () { throw notYet('identify', 6); }
  async addDevice () { throw notYet('addDevice', 6); }
  async updateDevice () { throw notYet('updateDevice', 6); }
  async removeDevice () { throw notYet('removeDevice', 6); }
  async checkFirmware () { throw notYet('checkFirmware', 8); }
  async updateFirmware () { throw notYet('updateFirmware', 8); }
}


/**
 * The error for a method from a later milestone.
 *
 * @param {string} method
 * @param {number} milestone
 * @returns {Error}
 */
function notYet (method, milestone) {
  return new Error(`${method}() is not built yet: it comes with milestone ` +
    `${milestone} (see ROADMAP.md)`);
}
