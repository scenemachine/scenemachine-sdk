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

import { Hub } from './internal/Hub.mjs';
import { Room } from './internal/Room.mjs';
import { UsbLink, choose } from './internal/UsbLink.mjs';
import { realClock } from './internal/clock.mjs';
import { SceneMachinePlugin } from './plugins/SceneMachinePlugin.mjs';

export class SceneMachine {
  #room;
  #hub;
  #usb;
  #lastStatus = '';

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
    const clock = realClock;
    const serial = globalThis.navigator?.serial ?? null;
    this.#hub = new Hub({
      clock,
      onChange: restarted => this.#changed(restarted),
      onTrouble: code => this.#usb.trouble(code),
    });
    this.#usb = new UsbLink({
      serial, hub: this.#hub, clock, onChange: () => this.#changed(),
    });
    this.#room = new Room({
      hub: this.#hub,
      clock,
      plugins: [new SceneMachinePlugin(), ...plugins],
      refreshMs,
      discoverOnConnect: true,
    });
    this.#usb.start();   // reconnects to a hub this page has used before
  }

  /**
   * Starts calling fn when an event happens: "hub-changed",
   * "device-changed", "devices-changed", "device-event" or "error".
   * "hub-changed" gets { connected, hub, problem }.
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

  // Whether a hub is connected and answering.
  get connected () {
    return this.#usb.connected;
  }

  /**
   * The hub's own report ({ chip, usb, mac, firmware, queue, ... },
   * docs/HUB.md, "The report"), plus via, the USB API in use; or null
   * while no hub is connected.
   *
   * @returns {object|null}
   */
  get hub () {
    const report = this.#hub.report;
    return report ? { ...report, via: 'webserial' } : null;
  }

  /**
   * Why there's no hub, as a code (js/README.md, "Connecting"), or null
   * while one is connected.
   *
   * @returns {string|null}
   */
  get problem () {
    return this.#usb.problem;
  }

  /**
   * Whether this browser can reach a hub at all, and how. A page can check
   * before anyone clicks, and suggest another browser if not.
   *
   * @example
   * if (!SceneMachine.support().usb) {
   *   note.textContent = 'Use Chrome or Edge on a laptop or Chromebook.';
   * }
   *
   * @returns {{usb: boolean, via: string|null}}
   */
  static support () {
    const via = choose(globalThis.navigator);
    return { usb: via !== null, via };
  }

  /**
   * Shows the browser's chooser and connects to the hub picked. Call it
   * from a click. Only needed once: after that the page reconnects by
   * itself, on reload and when the hub is plugged back in.
   *
   * @example
   * connectButton.onclick = async () => {
   *   try {
   *     await sm.connect();
   *   } catch (error) {
   *     if (error.code !== 'cancelled') status.textContent = error.message;
   *   }
   * };
   *
   * @returns {Promise<void>}
   * @throws {Error} with code: cancelled, busy, not-a-hub, lost or no-usb
   */
  connect () {
    return this.#usb.connect();
  }

  /**
   * Closes the hub, and stops reconnecting until connect() is called again.
   *
   * @returns {Promise<void>}
   */
  disconnect () {
    return this.#usb.disconnect();
  }

  /**
   * Names the hub after its room. The room is kept on the hub, and given
   * to every device paired through it; a new name is sent to the devices
   * already paired here too (missed lists any that didn't answer). A USB
   * name and landing page (name, url) need a USB-OTG hub, which isn't
   * built yet (docs/HUB.md), so for now they come back in unsupported.
   *
   * @example
   * await sm.setHubIdentity({ room: 'choshu-north' });
   *
   * @param {{room?: string, name?: string, url?: string}} identity
   * @returns {Promise<{hub: object, unsupported: string[],
   *   missed: string[]}>}
   * @throws {TypeError} a room that isn't a name (letters, digits, . _ -)
   * @throws {RangeError} code 'too-long': a room over 32 characters, a
   *   name over 60 or a URL over 200
   */
  async setHubIdentity ({ room, name, url } = {}) {
    const limits = { room: 32, name: 60, url: 200 };
    for (const [key, value] of Object.entries({ room, name, url })) {
      if (value === undefined) continue;
      if (typeof value !== 'string') {
        throw new TypeError(`The hub's ${key} must be a string`);
      }
      if (value.length > limits[key]) {
        const error = new RangeError(`The hub's ${key} is over ` +
          `${limits[key]} characters`);
        error.code = 'too-long';
        throw error;
      }
    }
    if (room !== undefined && room !== '' && !/^[A-Za-z0-9._-]+$/.test(room)) {
      throw new TypeError('A room is letters, digits, ".", "_" and "-"');
    }
    const unsupported = [];
    let missed = [];
    if (room !== undefined) {
      const before = this.#hub.report?.room;
      await this.#hub.command(`room=${room}`);
      if (room !== '' && room !== before) {
        missed = await this.#room.renameRoom(room);
      }
    }
    for (const [key, value] of Object.entries({ name, url })) {
      if (value === undefined) continue;
      try {
        await this.#hub.command(`${key}=${value}`);
      } catch (error) {
        if (error.hubError !== 'unsupported') throw error;
        unsupported.push(key);
      }
    }
    return { hub: this.hub, unsupported, missed };
  }

  /**
   * Finds our devices in range, in this room or another or none, so a
   * setup page can list them. Ones paired with this hub join sm.devices.
   * The SDK asks by itself whenever a hub connects.
   *
   * @example
   * const found = await sm.discover();
   * const newOnes = found.filter(f => f.paired !== 'here');
   *
   * @param {{timeoutMs?: number}} [options] how long to listen, default
   *   1500
   * @returns {Promise<object[]>} { id, plugin, nickname, name, type, tags,
   *   settings, board, firmware, paired: 'here' | 'other' | 'none', room }
   */
  discover (options) {
    return this.#room.discover(options);
  }

  /**
   * Makes a device blink for a few seconds, so a person can see which one
   * it is. Works for a device found but not added yet, too.
   *
   * @param {object} device a record (sm.device(name)) or a found device
   * @returns {Promise<void>}
   */
  identify (device) {
    return this.#room.identify(device);
  }

  /**
   * Claims a found device for this room: it obeys only this hub from now
   * on, and keeps the name, tags and settings given. A device from another
   * room (found.paired is 'other') is taken too, so ask first.
   *
   * @example
   * await sm.addDevice(found, { name: 'ceiling', tags: ['over'],
   *   pixels: 371 });
   *
   * @param {object} found
   * @param {object} [changes] { name, tags, ...settings }
   * @returns {Promise<object>} its record
   */
  addDevice (found, changes) {
    return this.#room.addDevice(found, changes);
  }

  /**
   * Changes a device's name, tags or settings (a strip's pixels, order,
   * power, reversed, window). With { keep: false } they show at once but
   * aren't kept, for trying a change out; a later call with keep (the
   * default) keeps them.
   *
   * @example
   * await sm.updateDevice('ceiling', { pixels: 360 }, { keep: false });
   * await sm.updateDevice('ceiling', {});   // keep what's showing
   *
   * @param {string} name
   * @param {object} changes
   * @param {{keep?: boolean}} [options]
   * @returns {Promise<object>} its record
   */
  updateDevice (name, changes, options) {
    return this.#room.updateDevice(name, changes, options);
  }

  /**
   * Lets a device go from the room. Its settings go back to its sketch's.
   * One that doesn't answer leaves the list anyway, with unpaired false.
   *
   * @param {string} name
   * @returns {Promise<{unpaired: boolean}>}
   */
  removeDevice (name) {
    return this.#room.removeDevice(name);
  }

  async checkFirmware () { throw notYet('checkFirmware', 11); }
  async updateFirmware () { throw notYet('updateFirmware', 11); }

  // Fires "hub-changed", once per real change. A hub that restarted counts
  // as a change even if nothing else did.
  #changed (restarted = false) {
    const status = {
      connected: this.connected, hub: this.hub, problem: this.problem,
    };
    const { uptime, dropped, ...steady } = status.hub ?? {};
    const key = JSON.stringify([status.connected, status.problem, steady]);
    if (key === this.#lastStatus && !restarted) return;
    this.#lastStatus = key;
    this.#room.hubChanged(status);
  }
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
