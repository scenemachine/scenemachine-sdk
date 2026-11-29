/**
 * FakeDevice.mjs: a pretend Scene Machine device, for the setup tests.
 *
 * It answers the setup messages the way the Arduino library does
 * (arduino/src/SceneMachineDevice.cpp, takeCommand()): `who` with `iam` and
 * its settings, `pair`, `unpair`, `cfg` and `blink`. It obeys only its hub
 * once paired, as a real one does. Several can share one FakeHub:
 *
 *   const devices = [new FakeDevice(hub, MAC_A), new FakeDevice(hub, MAC_B)];
 *   FakeDevice.answerFor(hub, devices);
 *
 * Its answers come a moment later (on the next turn of the event loop), not
 * after a random wait: the tests move a FakeClock past any listening time.
 */

import { decodeMessage, encodeMessage } from '../../internal/message.mjs';
import { nicknameFor } from '../../internal/names.mjs';

// The hub's MAC, as the fake hub's devices hear it.
export const HUB_MAC = '02:00:00:00:00:0A';

// A pretend public key, 43 characters as a real one is.
const PUBLIC_KEY = 'x'.repeat(43);

export class FakeDevice {
  // What it was told to show: every state message, and blinks.
  states = [];
  blinks = 0;

  // Set to true to make it ignore everything, like a device out of range.
  silent = false;

  #hub;
  #mac;
  #defaults;
  #settings;
  #kept;
  #pairedTo = null;
  #room = null;
  #lastWho = null;

  /**
   * @param {object} hub a FakeHub
   * @param {string} mac
   * @param {object} [defaults] its sketch's settings, name and tags
   *   included; the name is its nickname if not given
   */
  constructor (hub, mac, defaults = {}) {
    this.#hub = hub;
    this.#mac = mac;
    this.nickname = nicknameFor(mac);
    this.#defaults = { name: this.nickname, tags: [], pixels: 3, order: 'grb',
      power: 0, reversed: 0, window: 0, ...defaults };
    this.#settings = { ...this.#defaults };
    this.#kept = { ...this.#defaults };
  }

  /**
   * Has every device hear what the fake hub sends.
   *
   * @param {object} hub
   * @param {FakeDevice[]} devices
   */
  static answerFor (hub, devices) {
    hub.onSend(sent => {
      for (const device of devices) device.hear(sent, HUB_MAC);
    });
  }

  // Its settings now, and what it would come back with after a power cut.
  get settings () {
    return { ...this.#settings };
  }

  get kept () {
    return { ...this.#kept };
  }

  get paired () {
    return this.#pairedTo !== null;
  }

  get room () {
    return this.#room;
  }

  /**
   * Pairs it with another hub, as if that room had taken it.
   *
   * @param {string} hubMac
   * @param {string} room
   */
  pairElsewhere (hubMac, room) {
    this.#pairedTo = hubMac;
    this.#room = room;
  }

  /**
   * One message from the hub, if it's to everyone or to this device.
   *
   * @param {{to: string, message: string}} sent
   * @param {string} from the sending hub's MAC
   */
  hear ({ to, message }, from) {
    if (this.silent || (to !== '*' && to !== this.#mac)) return;
    const said = decodeMessage(message);
    const mine = this.#pairedTo === null || this.#pairedTo === from;
    if (said.seq !== undefined) {
      if (mine) this.states.push(said);
      return;
    }
    if (said.who !== undefined) {
      if (said.who === this.#lastWho) return;
      this.#lastWho = said.who;
      this.#answerWho(from);
    } else if (said.blink !== undefined) {
      this.blinks++;
    } else if (said.pair === 1) {
      // Only while in no room, and only with a locked key to unlock.
      if (this.#pairedTo !== null || said.key === undefined) return;
      this.#pairedTo = from;
      this.#room = said.room ?? null;
      this.#answerWho(from);
    } else if (!mine) {
      // Paired elsewhere: the rest is only for its own hub.
    } else if (said.room !== undefined && Object.keys(said).length === 1) {
      if (this.#pairedTo === null) return;
      this.#room = said.room;
      this.#answerWho(from);
    } else if (said.unpair === 1) {
      // Its answer is still signed, with the key it's about to forget.
      this.#pairedTo = null;
      this.#room = null;
      this.#settings = { ...this.#defaults };
      this.#kept = { ...this.#defaults };
      this.#answerWho(from, 'ok');
    } else if (said.cfg !== undefined) {
      const { cfg, keep, reset, clear, ...changes } = said;
      for (const key of [reset ?? []].flat()) {
        if (key in this.#defaults) this.#settings[key] = this.#defaults[key];
      }
      for (const key of [clear ?? []].flat()) {
        if (key === 'tags') this.#settings.tags = [];
      }
      for (const [key, value] of Object.entries(changes)) {
        if (key in this.#settings) this.#settings[key] = value;
      }
      if (keep === 1) this.#kept = { ...this.#settings };
      this.#sendSettings();
    }
  }

  // Answers who's there: iam, then its settings.
  #answerWho (asker, auth) {
    let paired = 'none';
    if (this.#pairedTo !== null) {
      paired = this.#pairedTo === asker ? 'here' : 'other';
    }
    const iam = { iam: this.nickname, board: 'esp32c3', lib: '0.2.0',
      fw: '1.0.0', paired, type: 'led' };
    if (this.#room) iam.room = this.#room;
    if (this.#pairedTo === null) iam.pk = PUBLIC_KEY;
    this.#say(encodeMessage(iam), auth);
    this.#sendSettings(auth);
  }

  // Sends its settings in two parts, as a long list would come.
  #sendSettings (auth) {
    const entries = Object.entries(this.#settings)
      .filter(([, value]) => !(Array.isArray(value) && value.length === 0));
    const half = Math.ceil(entries.length / 2);
    const parts = [entries.slice(0, half), entries.slice(half)];
    parts.forEach((part, i) => this.#say(encodeMessage({
      cfg: i + 1, of: 2, ...Object.fromEntries(part),
    }), auth));
  }

  // Says something, as the hub would pass it up: signed and checked
  // (auth 'ok') once it's paired with that hub, unsigned before.
  #say (message, auth = this.#pairedTo === HUB_MAC ? 'ok' : 'none') {
    setTimeout(() => this.#hub.deviceSays(this.#mac, message, -60, auth), 0);
  }
}
