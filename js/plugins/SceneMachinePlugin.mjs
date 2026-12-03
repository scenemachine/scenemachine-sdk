/**
 * SceneMachinePlugin.mjs: drives Scene Machine's own devices.
 *
 * A plugin teaches the SDK one family of devices. This one is built in: it
 * talks to devices running the Arduino SDK, over ESP-NOW, the hub's radio.
 *
 * Why is it a plugin at all, when it's always included? So plugins are real.
 * If the SDK's own devices go through the same door as Govee bulbs or yours,
 * that door has to work, and this file shows anyone exactly how to build one
 * (js/README.md, "Writing a plugin").
 *
 * - apply() sends a state. Normally that's one broadcast, a message every
 *   device in range hears; each device checks the filter in the message and
 *   acts only if it's meant. Why not a message to each device? One radio
 *   packet reaches every device at the same moment, so a whole room changes
 *   together, and the radio stays quiet. With confirm, it instead sends the
 *   message to each device's MAC address (its hardware id) asking for an
 *   ack, a "got it", and resends until each answers or time runs out.
 * - listen() reads what devices send back: acks, events ("something
 *   happened", which this plugin answers with got= so the device stops
 *   resending) and reports ("how things are now").
 * - discover(), identify(), pair(), unpair() and configure() set devices
 *   up, for a room setup page: who's there, blink, claim one for the room,
 *   let one go, and change its settings (docs/MESSAGE_FORMAT.md, "Setting
 *   devices up"). Devices keep their own name, tags and settings, so
 *   asking who's there is how the SDK learns a room's devices.
 * - Signing (docs/SECURITY.md): the hub signs what it sends, and checks
 *   what it hears, saying how it went in `auth`. A device paired with this
 *   room is listened to only when its message checked out (`ok`); a device
 *   in no room signs nothing (`none`), and is listened to as before.
 *
 * Messages are built and read by js/internal/message.mjs
 * (docs/MESSAGE_FORMAT.md).
 */

import {
  toMessage, fromMessage, encodeMessage, decodeMessage,
} from '../internal/message.mjs';
import { nextSeq } from '../internal/seq.mjs';
import { base64url, startMessage } from '../internal/firmware.mjs';

// How often a confirmed message is resent while waiting for an ack.
export const RESEND_MS = 250;

// How long a device may wait to answer `who` (SM_WHO_SPREAD_MS on the
// device), and how long discover() listens by default: that and a little.
export const WHO_SPREAD_MS = 1000;
export const DISCOVER_MS = 1500;

// How long pair(), unpair() and configure() wait for the device's answer,
// and how often they ask again meanwhile.
export const SETUP_MS = 3000;
export const SETUP_RESEND_MS = 500;

// A firmware update (docs/MESSAGE_FORMAT.md, "Firmware updates"): the most
// image bytes in one chunk (SM_UPDATE_CHUNK), how many chunks go before
// waiting to hear where the device is, how long to wait, and how long a
// device may say nothing at all before the update is given up.
export const CHUNK = 240;
export const WINDOW = 16;
export const UPDATE_WAIT_MS = 1000;
export const UPDATE_SILENT_MS = 10000;

// How many recent event numbers to remember per device, to drop repeats.
const EVENT_MEMORY = 16;

export class SceneMachinePlugin {
  static id = 'scenemachine';
  static refresh = true;

  #waiting = new Map();   // `${mac}|${seq}` -> resolve, for confirms
  #acked = new Set();     // acks that arrived before anyone waited
  #recentEvents = new Map();   // mac -> recent es numbers
  #lastWho = -1;
  #heard = new Map();     // mac -> what it said of itself: { iam, settings }
  #parts = new Map();     // mac -> settings parts, while they arrive
  #setupWaiters = new Set();   // fn(mac, kind), for pair() and the rest
  #updateWaiters = new Set();  // fn(mac, answer), for update()

  /**
   * Sends one state to some of our devices.
   *
   * @param {object} hub the hub's pipes; this plugin uses hub.espnow
   * @param {object[]} devices the devices the filter matched
   * @param {Object<string, *>} values the state, without fade
   * @param {object} options
   * @param {number} options.seq
   * @param {object} options.filter
   * @param {number} [options.fade] milliseconds, only on the first send
   * @param {boolean} [options.confirm] ask each device for an ack
   * @param {number} [options.timeoutMs] how long to wait for acks
   * @param {object} options.clock the SDK's clock (js/internal/clock.mjs)
   * @returns {Promise<{confirmed: string[]}>} ids of the devices that acked
   */
  async apply (hub, devices, values, options) {
    const { seq, filter, fade, confirm, timeoutMs = 2000, clock } = options;
    const withFade = fade ? { ...values, fade } : values;
    if (!confirm) {
      await hub.espnow.broadcast(toMessage({ seq, filter, values: withFade }));
      return { confirmed: [] };
    }
    const results = await Promise.all(devices.map(device => this.#confirm(
      hub, clock, device, seq, withFade, timeoutMs)));
    return { confirmed: devices.filter((_, i) => results[i]).map(d => d.id) };
  }

  /**
   * Starts listening to what our devices send back. Called once, when the
   * hub connects.
   *
   * @param {object} hub
   * @param {object} room what the plugin reports to
   * @param {function(string): boolean} room.known whether an id is in the room
   * @param {function(string, number): void} room.heard a device was heard
   * @param {function(string, string, object): void} room.event
   * @param {function(string, object): void} room.report
   * @param {function(Error, string): void} room.error
   */
  listen (hub, room) {
    hub.espnow.on('message', ({ from, rssi, message, auth = 'none' }) => {
      const pairedHere = room.pairedHere?.(from) ?? false;
      if (isSetupAnswer(message)) {
        // Who a device in another room says it is can't check out with
        // our key, and needn't: it changes nothing here.
        if (pairedHere && auth !== 'ok') return;
        this.#gotSetup(from, message, room);
        return;
      }
      if (/^upd=/.test(message)) {
        // An update's answers, from a device here or one in no room.
        if (pairedHere ? auth !== 'ok' : auth !== 'none') return;
        let said;
        try {
          said = decodeMessage(message);
        } catch {
          return;
        }
        for (const fn of this.#updateWaiters) fn(from, said);
        return;
      }
      if (!room.known(from)) return;
      if (auth !== 'ok' && (pairedHere || auth !== 'none')) return;
      let heard;
      try {
        heard = fromMessage(message);
      } catch (error) {
        room.error(error, `a message from ${from}`);
        return;
      }
      room.heard(from, rssi);
      if (heard.ack !== undefined && heard.seq === undefined) {
        this.#gotAck(from, heard.ack);
      }
      if (heard.evt !== undefined) this.#gotEvent(hub, room, from, heard);
      if (heard.rep !== undefined) room.report(from, heard.values);
    });
  }

  /**
   * Asks who's there, and listens for the answers. Every one of our
   * devices in range answers, whichever room it's in, saying which.
   *
   * @param {object} hub
   * @param {object} options
   * @param {number} [options.timeoutMs] how long to listen
   * @param {object} options.clock
   * @returns {Promise<object[]>} what each device said of itself: { id,
   *   plugin, nickname, name, type, tags, settings, board, firmware,
   *   paired ('here', 'other' or 'none'), room }
   */
  async discover (hub, { timeoutMs = DISCOVER_MS, clock }) {
    const who = nextSeq(clock.now(), this.#lastWho);
    this.#lastWho = who;
    const since = new Set();
    const note = mac => since.add(mac);
    this.#setupWaiters.add(note);
    try {
      await hub.espnow.broadcast(encodeMessage({ who }));
      await clock.sleep(timeoutMs);
    } finally {
      this.#setupWaiters.delete(note);
    }
    return [...since].map(mac => this.#found(mac)).filter(Boolean);
  }

  /**
   * Makes a device blink for a few seconds, so a person can see which it
   * is. Any of our devices blinks for any hub, paired or not.
   *
   * @param {object} hub
   * @param {object} device a record, or what discover() found
   */
  async identify (hub, device) {
    await hub.espnow.send(device.id, encodeMessage({ blink: 1 }));
  }

  /**
   * Claims a device for this hub's room. A device in another room accepts
   * too: the page should ask first.
   *
   * @param {object} hub
   * @param {object} found what discover() found
   * @param {object} options
   * @param {string} [options.room] the hub's room, for the device to keep
   * @param {object} options.clock
   * @returns {Promise<object>} the device as it now says it is
   */
  async pair (hub, found, { room, clock }) {
    if (!found.pk) {
      const error = new Error(`${found.name} has no key to pair with: its ` +
        'firmware is from before signed messages');
      error.code = 'no-key';
      throw error;
    }
    let request = `pair ${found.id} ${found.pk}`;
    if (room) request += ` ${room}`;
    return this.#setup(hub, clock, found.id, [() => hub.command(request)],
      'here');
  }

  /**
   * Lets a device go: it belongs to no room, and every setting is back to
   * the sketch's default.
   *
   * @param {object} hub
   * @param {object} device
   * @param {object} options
   * @param {object} options.clock
   * @returns {Promise<object>} the device as it now says it is
   */
  async unpair (hub, device, { clock }) {
    return this.#setup(hub, clock, device.id, [encodeMessage({ unpair: 1 })],
      'none');
  }

  /**
   * Tells a device paired here that its room was renamed, so another
   * room's setup page names it right.
   *
   * @param {object} hub
   * @param {object} device
   * @param {object} options
   * @param {string} options.room the new name
   * @param {object} options.clock
   * @returns {Promise<object>} the device as it now says it is
   */
  async renameRoom (hub, device, { room, clock }) {
    return this.#setup(hub, clock, device.id, [encodeMessage({ room })],
      'here');
  }

  /**
   * Changes some of a device's settings: name, tags, and its own (a strip's
   * pixels, order, power, reversed and window). They apply at once; with
   * keep, the device also writes them to flash, so they last.
   *
   * @param {object} hub
   * @param {object} device
   * @param {object} changes the settings to change, by key
   * @param {object} options
   * @param {boolean} [options.keep] keep them, and any made before
   * @param {string[]} [options.reset] settings to put back to the defaults
   * @param {string[]} [options.clear] settings to empty: only tags can be
   * @param {object} options.clock
   * @returns {Promise<object>} the device as it now says it is
   */
  async configure (hub, device, changes,
    { keep = false, reset = [], clear = [], clock }) {
    const messages = settingsMessages(changes, { keep, reset, clear });
    return this.#setup(hub, clock, device.id, messages);
  }

  /**
   * Puts new firmware on one device, over the radio: the start (what the
   * image is), the publisher's signature, then the image in chunks, a
   * window at a time, going on from wherever the device says it got to.
   * The device checks it all, then restarts on it.
   *
   * @param {object} hub
   * @param {object} device a record, or what discover() found
   * @param {Uint8Array} image
   * @param {object} entry the image's manifest entry
   * @param {object} options
   * @param {object} options.clock
   * @param {function({have: number, size: number}): void} [options.onProgress]
   * @param {boolean} [options.downgrade] an older version, on purpose
   * @returns {Promise<void>} once the device has it, and is restarting
   * @throws {Error} code 'refused' (with why: name, board, older, sig,
   *   size, hash, flash) or 'no-answer'
   */
  async update (hub, device, image, entry,
    { clock, onProgress = () => {}, downgrade = false }) {
    const mac = device.id;
    const answers = [];
    let wake = null;
    const note = (from, said) => {
      if (from !== mac) return;
      answers.push(said);
      wake?.();
    };
    // Waits up to ms for an answer; returns them all, or [] if none came.
    const heard = async ms => {
      if (answers.length === 0) {
        await Promise.race([
          clock.sleep(ms),
          new Promise(resolve => { wake = resolve; }),
        ]);
        wake = null;
      }
      return answers.splice(0);
    };
    const refused = said => {
      const error = new Error(`${device.name ?? mac} refused the update: ` +
        `${said.why}`);
      error.code = 'refused';
      error.why = String(said.why);
      return error;
    };
    const ask = async () => {
      await hub.espnow.send(mac, startMessage(entry, { downgrade }));
      await hub.espnow.send(mac, `upd=sig&sig=${entry.signature}`);
    };

    this.#updateWaiters.add(note);
    try {
      let lastHeard = clock.now();
      await ask();
      while (true) {
        let got = null;
        for (const said of await heard(UPDATE_WAIT_MS)) {
          if (said.upd === 'no') throw refused(said);
          if (said.upd === 'done') {
            onProgress({ have: image.length, size: image.length });
            return;
          }
          if (said.upd === 'ok' || said.upd === 'have') got = said.have;
        }
        if (got === null) {
          if (clock.now() - lastHeard > UPDATE_SILENT_MS) {
            const error = new Error(`${device.name ?? mac} stopped answering`);
            error.code = 'no-answer';
            throw error;
          }
          await ask();            // where are you?
          continue;
        }
        lastHeard = clock.now();
        onProgress({ have: got, size: image.length });
        const sends = [];
        const end = Math.min(got + WINDOW * CHUNK, image.length);
        for (let offset = got; offset < end; offset += CHUNK) {
          const piece = image.subarray(offset, offset + CHUNK);
          sends.push(hub.espnow.sendChunk(mac, offset, base64url(piece)));
        }
        await Promise.all(sends);
      }
    } finally {
      this.#updateWaiters.delete(note);
    }
  }

  /**
   * Sends setup messages (strings, or functions that send something
   * themselves) to one device, in turn, and the last again until
   * the device answers it with its settings, or time runs out. With paired,
   * the settings count only after an `iam` saying it's paired so: pairing
   * is answered with both, and settings still on their way from before
   * mustn't be taken for the answer.
   *
   * @param {string} [paired] 'here' or 'none'
   * @returns {Promise<object>} what the device found says of itself
   * @throws {Error} code 'no-answer'
   */
  async #setup (hub, clock, mac, messages, paired) {
    let done = null;
    let iamSeen = paired === undefined;
    const answered = new Promise(resolve => {
      done = (from, said) => {
        if (from !== mac) return;
        if (said.kind === 'iam' && paired !== undefined) {
          iamSeen = said.paired === paired;
        } else if (said.kind === 'cfg' && iamSeen) {
          resolve(true);
        }
      };
    });
    this.#setupWaiters.add(done);
    try {
      const deadline = clock.now() + SETUP_MS;
      for (const [i, message] of messages.entries()) {
        const last = i === messages.length - 1;
        while (clock.now() < deadline) {
          if (typeof message === 'function') await message();
          else await hub.espnow.send(mac, message);
          if (!last) break;
          const wait = Math.min(SETUP_RESEND_MS, deadline - clock.now());
          const timeout = clock.sleep(wait).then(() => false);
          if (await Promise.race([answered, timeout])) return this.#found(mac);
        }
      }
    } finally {
      this.#setupWaiters.delete(done);
    }
    const error = new Error(`No answer from ${mac}`);
    error.code = 'no-answer';
    throw error;
  }

  /**
   * An `iam` or settings message from a device, in a room or not. Settings
   * come in parts (`cfg=1&of=2`); they count once all have come.
   */
  #gotSetup (from, message, room) {
    let said;
    try {
      said = decodeMessage(message);
    } catch (error) {
      room.error(error, `a message from ${from}`);
      return;
    }
    const known = this.#heard.get(from) ?? { iam: null, settings: null };
    let kind;
    if (said.iam !== undefined) {
      known.iam = said;
      kind = 'iam';
    } else {
      const parts = said.cfg === 1 ? [] : (this.#parts.get(from) ?? []);
      parts[said.cfg - 1] = said;
      this.#parts.set(from, parts);
      if (parts.filter(Boolean).length < said.of) return;
      this.#parts.delete(from);
      known.settings = Object.assign({}, ...parts.map(
        ({ cfg, of, ...rest }) => rest));
      kind = 'cfg';
    }
    this.#heard.set(from, known);
    if (room.known(from)) room.heard(from);
    const found = this.#found(from);
    for (const fn of this.#setupWaiters) fn(from, { ...said, kind });
    if (found && kind === 'cfg') room.setUp?.(found);
  }

  /**
   * What a device has said of itself, as discover() gives it, or null if
   * it hasn't said both who it is and its settings yet.
   */
  #found (mac) {
    const known = this.#heard.get(mac);
    if (!known?.iam || !known.settings) return null;
    const { iam, board, lib, fw, fwname, flash, paired, room, type, pk } =
      known.iam;
    const { name, tags, ...settings } = known.settings;
    return {
      id: mac,
      plugin: SceneMachinePlugin.id,
      nickname: String(iam),
      name: String(name ?? iam),
      type: type === undefined ? null : String(type),
      tags: tags === undefined ? [] : [tags].flat().map(String),
      settings,
      board: board ?? null,
      firmware: fw === undefined ? null : String(fw),
      firmwareName: fwname === undefined ? null : String(fwname),
      flash: flash === undefined ? null : Number(flash),
      library: lib === undefined ? null : String(lib),
      paired: paired ?? 'none',
      room: room === undefined ? null : String(room),
      pk: pk === undefined ? null : String(pk),
    };
  }

  /**
   * Sends a confirmed message to one device until it acks or time runs out.
   *
   * @returns {Promise<boolean>} whether it acked
   */
  async #confirm (hub, clock, device, seq, values, timeoutMs) {
    const message = toMessage({
      seq, filter: { name: device.name }, values, ack: true,
    });
    const key = `${device.id}|${seq}`;
    const deadline = clock.now() + timeoutMs;
    while (clock.now() < deadline) {
      if (this.#acked.delete(key)) return true;
      await hub.espnow.send(device.id, message);
      const wait = Math.min(RESEND_MS, deadline - clock.now());
      if (await this.#waitForAck(clock, key, wait)) return true;
    }
    return this.#acked.delete(key);
  }

  /**
   * Waits up to ms for an ack.
   *
   * @returns {Promise<boolean>}
   */
  #waitForAck (clock, key, ms) {
    if (this.#acked.delete(key)) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = clock.setTimeout(() => {
        this.#waiting.delete(key);
        resolve(false);
      }, ms);
      this.#waiting.set(key, () => {
        clock.clearTimeout(timer);
        this.#waiting.delete(key);
        resolve(true);
      });
    });
  }

  // An ack arrived: settle whoever waits for it, or keep it for later.
  #gotAck (from, seq) {
    const key = `${from}|${seq}`;
    const resolve = this.#waiting.get(key);
    if (resolve) resolve();
    else this.#acked.add(key);
  }

  // An event arrived: answer it, and pass it on unless it's a repeat.
  #gotEvent (hub, room, from, heard) {
    const es = heard.es;
    if (!Number.isInteger(es)) {
      room.error(new TypeError('An event without an es number'), from);
      return;
    }
    hub.espnow.send(from, encodeMessage({ got: es }))
      .catch(error => room.error(error, `answering an event from ${from}`));
    const recent = this.#recentEvents.get(from) ?? [];
    if (recent.includes(es)) return;
    recent.push(es);
    if (recent.length > EVENT_MEMORY) recent.shift();
    this.#recentEvents.set(from, recent);
    room.event(from, heard.evt, heard.values);
  }
}


/**
 * Whether a device's message says who it is (iam=) or how it's set
 * (cfg=1&of=2). Devices put that key first, but a message's keys can come
 * in any order, so it's read to be sure.
 *
 * @param {string} message
 * @returns {boolean}
 */
function isSetupAnswer (message) {
  if (!/(^|&)(iam|cfg)=/.test(message)) return false;
  try {
    const said = decodeMessage(message);
    return said.iam !== undefined ||
      (Number.isInteger(said.cfg) && Number.isInteger(said.of));
  } catch {
    return false;
  }
}


/**
 * Whether a message would be short enough to send.
 *
 * @param {object} flat
 * @returns {boolean}
 */
function fits (flat) {
  try {
    encodeMessage(flat);
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}


/**
 * The messages that change a device's settings: as few as fit, the last
 * one with keep, reset and clear, so the device keeps them all at once.
 *
 * @param {object} changes
 * @param {{keep: boolean, reset: string[], clear: string[]}} options
 * @returns {string[]}
 * @throws {TypeError|RangeError} a value no message can carry
 */
function settingsMessages (changes, { keep, reset, clear }) {
  const last = {};
  if (keep) last.keep = 1;
  if (reset.length > 0) last.reset = reset;
  if (clear.length > 0) last.clear = clear;
  const messages = [];
  let current = {};
  for (const [key, value] of Object.entries(changes)) {
    if (['cfg', 'keep', 'of', 'reset', 'clear', 'ctr', 'sig'].includes(key)) {
      throw new TypeError(`"${key}" can't be a setting`);
    }
    const next = { ...current, [key]: value };
    const full = !fits({ cfg: 1, ...next, ...last });
    if (Object.keys(current).length > 0 && full) {
      messages.push(encodeMessage({ cfg: 1, ...current }));
      current = { [key]: value };
    } else {
      current = next;
    }
  }
  messages.push(encodeMessage({ cfg: 1, ...current, ...last }));
  return messages;
}
