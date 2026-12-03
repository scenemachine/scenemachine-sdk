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

  // Its firmware, for updates: name, board and version, and the publisher
  // signature it takes (a real device checks ECDSA; this one compares).
  firmware = { name: 'hello-leds', board: 'esp32c3', version: '1.0.0' };
  goodSignature = 'S'.repeat(86);

  // An update: the image it expects (a real one checks the SHA-256), what
  // has come, and chunks to lose on purpose (by number, once each).
  expectImage = null;
  received = [];
  loseChunks = new Set();
  updated = false;
  #update = null;      // { size, signed } while one is under way
  #chunksSince = 0;
  #chunkCount = 0;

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
  hear ({ to, message, chunk }, from) {
    if (this.silent || (to !== '*' && to !== this.#mac)) return;
    if (chunk) {
      this.#takeChunk(chunk);
      return;
    }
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
    } else if (said.upd !== undefined) {
      if (mine) this.#takeUpdate(said);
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

  // An update's start or signature, as SceneMachineDevice::takeUpdate().
  #takeUpdate (said) {
    if (said.upd === 'sig') {
      if (!this.#update) return;
      if (said.sig !== this.goodSignature) {
        this.#update = null;
        this.#say('upd=no&why=sig');
        return;
      }
      this.#update.signed = true;
      this.#say(`upd=ok&have=${this.received.length}`);
      return;
    }
    const { name, board, version } = this.firmware;
    let why = null;
    if (String(said.upd) !== name) why = 'name';
    else if (said.board !== board) why = 'board';
    else if (String(said.v) < version && said.down !== 1) why = 'older';
    if (why) {
      this.#say(`upd=no&why=${why}`);
      return;
    }
    if (this.#update?.size === said.size && this.#update.signed) {
      this.#say(`upd=ok&have=${this.received.length}`);   // carry on
      return;
    }
    this.#update = { size: said.size, signed: false };
    this.received = [];
  }

  // A chunk, as SceneMachineDevice::takeChunk(): only the next in order.
  #takeChunk ({ offset, base64 }) {
    if (!this.#update?.signed) return;
    const number = this.#chunkCount++;
    if (this.loseChunks.delete(number)) return;
    if (offset !== this.received.length) {
      this.#say(`upd=have&have=${this.received.length}`);
      return;
    }
    const text = atob(base64.replace(/-/g, '+').replace(/_/g, '/'));
    for (const c of text) this.received.push(c.charCodeAt(0));
    if (this.received.length === this.#update.size) {
      const same = this.expectImage &&
        this.expectImage.every((b, i) => b === this.received[i]);
      this.#update = null;
      if (!same) {
        this.#say('upd=no&why=hash');
        return;
      }
      this.updated = true;
      this.#say('upd=done');
      return;
    }
    if (++this.#chunksSince >= 16) {
      this.#chunksSince = 0;
      this.#say(`upd=have&have=${this.received.length}`);
    }
  }

  // Answers who's there: iam, then its settings.
  #answerWho (asker, auth) {
    let paired = 'none';
    if (this.#pairedTo !== null) {
      paired = this.#pairedTo === asker ? 'here' : 'other';
    }
    const iam = { iam: this.nickname, board: this.firmware.board,
      lib: '0.3.0', fw: this.firmware.version, fwname: this.firmware.name,
      flash: 4, paired, type: 'led' };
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
