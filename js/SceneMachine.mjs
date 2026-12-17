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
 * sm.set({ type: 'led' }, { effect: 'flame', color: '#ff3300' });
 */

import { Hub } from './internal/Hub.mjs';
import { Room } from './internal/Room.mjs';
import { UsbLink, choose } from './internal/UsbLink.mjs';
import { realClock } from './internal/clock.mjs';
import { SceneMachinePlugin } from './plugins/SceneMachinePlugin.mjs';
import {
  DEFAULT_MANIFEST, readManifest, newestImage, downloadImage, compareVersions,
  base64url, startMessage,
} from './internal/firmware.mjs';

// The hub's own update: how many chunks are in flight at once (its queue).
const HUB_CHUNKS_AT_ONCE = 8;
const HUB_CHUNK = 240;

// How long after an update the devices are asked who they are again, so
// their new versions show: time to restart, and start the radio.
const AFTER_UPDATE_MS = 5000;

// How long a hub given a new USB name has to drop off USB, and then to come
// back under it (docs/HUB.md, "The hub's identity").
const RENAME_GONE_MS = 3000;
const RENAME_BACK_MS = 10000;

export class SceneMachine {
  #room;
  #hub;
  #usb;
  #clock;
  #lastStatus = '';
  #manifestUrl;
  #fetch;

  /**
   * @param {object} [options]
   * @param {object[]} [options.plugins] extra plugins (Govee, yours);
   *   Scene Machine's own devices are always included
   * @param {number} [options.refreshMs] how often latest states are re-sent,
   *   default 1000; 0 turns refresh off
   * @param {number} [options.statusMs] how often to ask devices for status
   *   (from a later milestone)
   * @param {string} [options.firmwareManifest] the firmware list's URL;
   *   default ours, on scenemachine.org
   */
  constructor ({ plugins = [], refreshMs = 1000,
    firmwareManifest = DEFAULT_MANIFEST, fetch = globalThis.fetch } = {}) {
    const clock = realClock;
    this.#clock = clock;
    this.#manifestUrl = firmwareManifest;
    this.#fetch = (...args) => fetch(...args);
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
   * sm.set({ type: 'led' }, { effect: 'solid', color: '#ffffff' });
   * await sm.sleep(400);
   * sm.set({ type: 'led' },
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
   * already paired here too (missed lists any that didn't answer). The USB
   * name and landing page (name, url) need a hub on an S2 or S3's USB-OTG
   * port (its report says usb 'otg'); other hubs list them in unsupported.
   * A hub given a new one restarts to show it, and this waits until it's
   * back (docs/HUB.md, "The hub's identity").
   *
   * @example
   * await sm.setHubIdentity({
   *   room: 'choshu-north', name: 'Scene Machine - Choshu North',
   * });
   *
   * @param {{room?: string, name?: string, url?: string}} identity
   * @returns {Promise<{hub: object, unsupported: string[],
   *   missed: string[]}>}
   * @throws {TypeError} a room that isn't a name (letters, digits, . _ -),
   *   or a name or URL that isn't printable ASCII without " or \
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
    for (const [key, value] of Object.entries({ name, url })) {
      if (value !== undefined && !/^[ !#-[\]-~]*$/.test(value)) {
        throw new TypeError(`The hub's ${key} is printable ASCII, ` +
          'without " or \\');
      }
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
    let renamed = false;
    for (const [key, value] of Object.entries({ name, url })) {
      if (value === undefined || value === this.#hub.report?.[key]) continue;
      try {
        await this.#hub.command(`${key}=${value}`);
        renamed = true;
      } catch (error) {
        if (error.hubError !== 'unsupported') throw error;
        unsupported.push(key);
      }
    }
    if (renamed) await this.#restartUsb();
    return { hub: this.hub, unsupported, missed };
  }

  // Asks the hub to restart under its new USB name, and waits for it to go
  // and come back. The browser's permission follows the hub's serial
  // number, not its name, so it reconnects by itself.
  async #restartUsb () {
    const uptime = this.#hub.report?.uptime ?? Infinity;
    await this.#hub.command('restart-usb');
    const gone = this.#clock.now() + RENAME_GONE_MS;
    while (this.connected && (this.#hub.report?.uptime ?? 0) >= uptime &&
           this.#clock.now() < gone) {
      await this.#clock.sleep(50);
    }
    const back = this.#clock.now() + RENAME_BACK_MS;
    while (!this.connected && this.#clock.now() < back) {
      await this.#clock.sleep(100);
    }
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

  /**
   * Who's behind the firmware list: the room's devices, any found ones
   * passed in (a fresh device can be brought up to date before it's
   * added), and the hub. Only devices whose sketch names its firmware
   * (me.setFirmware(name, version)) can be checked.
   *
   * @example
   * const behind = await sm.checkFirmware();
   * // [{ name: 'ceiling', current: '0.3.0', latest: '0.3.1', ... }]
   *
   * @param {{found?: object[]}} [options] found devices to check too
   * @returns {Promise<object[]>} { name, device (the record or found one;
   *   null for the hub), hub (true for the hub), current, latest, entry }
   * @throws {Error} code 'manifest' if the list can't be read
   */
  async checkFirmware ({ found = [] } = {}) {
    const manifest = await readManifest(this.#manifestUrl, this.#fetch);
    const behind = [];
    const seen = new Set();
    for (const device of [...this.devices, ...found]) {
      if (seen.has(device.id)) continue;
      seen.add(device.id);
      if (!device.firmwareName || !device.board) continue;
      const entry = newestImage(manifest, device.firmwareName, device.board);
      if (!entry ||
          compareVersions(entry.version, device.firmware ?? '0') <= 0) {
        continue;
      }
      behind.push({ name: device.name, device, hub: false,
        current: device.firmware, latest: entry.version, entry,
        manifest: manifest.url });
    }
    const hub = this.hub;
    if (hub?.fwname && hub.chip) {
      const entry = newestImage(manifest, hub.fwname, hub.chip);
      if (entry && compareVersions(entry.version, hub.firmware) > 0) {
        behind.push({ name: 'hub', device: null, hub: true,
          current: hub.firmware, latest: entry.version, entry,
          manifest: manifest.url });
      }
    }
    return behind;
  }

  /**
   * Puts new firmware on devices, one at a time, then the hub (which
   * restarts, and reconnects by itself). Each image is downloaded and
   * checked against the list; each device checks the publisher's signature
   * itself, and switches only once all of it has come. Devices show their
   * progress, dark blue rising to cyan. Then the room is asked who's
   * there, so the new versions show.
   *
   * @example
   * const results = await sm.updateFirmware(behind, {
   *   onProgress: ({ name, percent }) => { bars[name].value = percent; },
   * });
   *
   * @param {object[]} items what checkFirmware() gave
   * @param {object} [options]
   * @param {function({name: string, percent: number}): void}
   *   [options.onProgress]
   * @returns {Promise<object[]>} { name, ok, error }, for each
   */
  async updateFirmware (items, { onProgress = () => {} } = {}) {
    const results = [];
    const ordered = [...items.filter(i => !i.hub), ...items.filter(i => i.hub)];
    for (const item of ordered) {
      const progress = ({ have, size }) => onProgress({
        name: item.name, percent: Math.floor(100 * have / size),
      });
      try {
        const image = await downloadImage({ url: item.manifest }, item.entry,
          this.#fetch);
        if (item.hub) {
          await this.#updateHub(image, item.entry, progress);
        } else {
          await this.#room.updateFirmware(item.device, image, item.entry,
            { onProgress: progress });
        }
        results.push({ name: item.name, ok: true });
      } catch (error) {
        results.push({ name: item.name, ok: false, error });
      }
    }
    if (results.some(r => r.ok) && this.connected) {
      await this.#clock.sleep(AFTER_UPDATE_MS);
      if (this.connected) await this.discover().catch(() => {});
    }
    return results;
  }

  /**
   * The hub's own update, over its USB line: the same start and signature
   * a device takes, then the image in chunks, a few in flight at once.
   * The hub restarts on it at the end.
   */
  async #updateHub (image, entry, onProgress) {
    const ask = async text => {
      const said = await this.#hub.command(text);
      const answer = Object.fromEntries(String(said.answer ?? '')
        .split('&').map(part => part.split('=')));
      if (answer.upd === 'no') {
        const error = new Error(`The hub refused the update: ${answer.why}`);
        error.code = 'refused';
        error.why = answer.why;
        throw error;
      }
      return answer;
    };
    await ask(`upd ${startMessage(entry)}`);
    let answer = await ask(`upd upd=sig&sig=${entry.signature}`);
    let have = Number(answer.have);
    while (have < image.length) {
      const pieces = [];
      for (let i = 0; i < HUB_CHUNKS_AT_ONCE; i++) {
        const offset = have + i * HUB_CHUNK;
        if (offset >= image.length) break;
        const piece = image.subarray(offset, offset + HUB_CHUNK);
        pieces.push(ask(`chunk ${offset} ${base64url(piece)}`));
      }
      for (answer of await Promise.all(pieces)) {
        if (answer.upd === 'done') {
          onProgress({ have: image.length, size: image.length });
          return;
        }
      }
      have = Number(answer.have);
      onProgress({ have, size: image.length });
    }
  }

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

