/*! Scene Machine SDK 0.4.1 | MIT License | https://github.com/scenemachine/scenemachine-sdk */
/**
 * Hub.mjs: talking to the hub, the board on USB, in its own protocol.
 *
 * The hub takes one request per line and answers each with one JSON line
 * (docs/HUB.md, "The USB protocol"). This class does the talking, and hands
 * plugins the hub's pipes: today just hub.espnow, the radio (with sendChunk()
 * for firmware updates).
 *
 * A few words:
 * - Line: one line of text on the USB port. Requests and answers are lines.
 *   What the hub carries over the radio are messages, in the format of
 *   docs/MESSAGE_FORMAT.md, which the hub passes along without reading.
 * - Link: one open USB port (js/internal/SerialLink.mjs). The Hub talks
 *   through whichever link it's given; links come and go as the hub is
 *   unplugged and plugged back in, but the Hub object stays the same, so
 *   plugins only ever meet one.
 * - Request and answer: `espnow id=7 * seq=...` goes down; one answer,
 *   {"ev":"sent","id":7}, comes back when it's done. The id ties them.
 * - Report: the hub's description of itself (its chip, its queue size, how
 *   long it's been running), in answer to `hub status`.
 * - Probe: asking a freshly opened port `hub status` to find out whether
 *   it's a hub at all.
 *
 * Why does it hold requests back? The hub has room for `queue` requests at
 * a time (8 today; its report says). The Hub sends at most that many
 * before their answers come back, and keeps the rest waiting in order. So
 * the hub is never handed more than it can hold, and nothing is lost. Why
 * not just send everything and let the hub cope? Because a hub that's full
 * can only refuse, and a refused state would be quietly missing from the
 * room until the next refresh.
 *
 * And why ignore everything before the probe's answer? A board with a
 * built-in USB port keeps what it wrote while nobody was listening, and
 * pours it out the moment the port opens: messages from minutes ago,
 * often the first one cut in half. An old "evt=solved" must not reach the
 * page as if it just happened. The answer to our own fresh question marks
 * where the present begins.
 */

// How long to wait for an answer before giving up on it.
const ANSWER_MS = 3000;

// How long a probe waits for a board to say it's a hub, and how often it
// asks again (opening can restart some boards, and they need a moment).
const PROBE_MS = 2000;
const PROBE_EVERY_MS = 500;

// After this many unanswered requests in a row, something is wrong with the
// link (docs/HUB.md: another program reading the same port, for one).
const MISSED_LIMIT = 3;

class Hub {
  #clock;
  #onChange;
  #onTrouble;
  #link = null;
  #ready = false;
  #report = null;
  #nextId = 1;
  #waiting = new Map();   // id -> { resolve, reject, timer }
  #queue = [];            // requests waiting for room: { text, resolve, ... }
  #listeners = new Set();
  #probe = null;          // { id, resolve } while probing
  #missed = 0;

  /**
   * @param {object} options
   * @param {object} options.clock the SDK's clock (js/internal/clock.mjs)
   * @param {function(boolean): void} [options.onChange] the report changed;
   *   called with true if the hub restarted
   * @param {function(string): void} [options.onTrouble] the link seems
   *   broken; called with a problem code ('no-answer')
   */
  constructor ({ clock, onChange = () => {}, onTrouble = () => {} }) {
    this.#clock = clock;
    this.#onChange = onChange;
    this.#onTrouble = onTrouble;

    // The radio pipe, as plugins see it (js/README.md, "The hub's pipes").
    this.espnow = Object.freeze({
      broadcast: async message => {
        await this.#request('espnow', `* ${message}`);
      },
      send: async (mac, message) => {
        const answer = await this.#request('espnow', `${mac} ${message}`);
        return answer.ok === true;
      },
      // One piece of a firmware update (docs/HUB.md, "chunk"), as base64.
      sendChunk: async (mac, offset, base64) => {
        const answer = await this.#request('chunk',
          `${mac} ${offset} ${base64}`);
        return answer.ok === true;
      },
      on: (event, fn) => {
        if (event === 'message') this.#listeners.add(fn);
      },
    });
  }

  /**
   * Sends one of the hub's own requests, like `room=choshu-north`, and
   * waits for its answer: the report, for the requests that change it.
   *
   * @param {string} text what follows `hub id=<n> `
   * @returns {Promise<object>}
   * @throws {Error} code 'hub-error' (with hubError) or 'lost'
   */
  command (text) {
    return this.#request('hub', text);
  }

  // Whether a hub is connected and has answered.
  get connected () {
    return this.#ready;
  }

  // A copy of the hub's latest report, or null while none is connected.
  get report () {
    return this.#report ? { ...this.#report } : null;
  }

  /**
   * Starts talking through an open link, and checks it's a hub. Lines from
   * the link must be passed to handleLine().
   *
   * @param {object} link an open link, with writeLine(line)
   * @returns {Promise<object>} the hub's report
   * @throws {Error} code 'not-a-hub' if no hub answers in time
   */
  async attach (link) {
    this.detach();
    this.#link = link;
    const id = this.#nextId++;
    const deadline = this.#clock.now() + PROBE_MS;
    let timer = null;
    const report = await new Promise(resolve => {
      this.#probe = { id, resolve };
      const ask = () => {
        if (this.#probe?.id !== id) return;
        const left = deadline - this.#clock.now();
        if (left <= 0) {
          resolve(null);
          return;
        }
        link.writeLine(`hub id=${id} status`).catch(() => {});
        timer = this.#clock.setTimeout(ask, Math.min(PROBE_EVERY_MS, left));
      };
      ask();
    });
    this.#clock.clearTimeout(timer);
    this.#probe = null;
    if (!report || this.#link !== link) {
      if (this.#link === link) this.#link = null;
      const error = new Error('That board did not answer like a hub');
      error.code = 'not-a-hub';
      throw error;
    }
    this.#report = report;
    this.#ready = true;
    this.#missed = 0;
    return this.report;
  }

  /**
   * Stops talking through the current link (it's the caller's to close).
   * Every request still waiting fails with code 'lost'.
   */
  detach () {
    this.#link = null;
    this.#ready = false;
    this.#report = null;
    this.#probe?.resolve(null);   // a probe in progress fails
    this.#probe = null;
    this.#failAll();
  }

  /**
   * One line from the hub.
   *
   * @param {string} line
   */
  handleLine (line) {
    let said;
    try {
      said = JSON.parse(line);
    } catch {
      return;   // a line cut short, or a board that isn't a hub
    }
    if (typeof said !== 'object' || said === null) return;

    if (this.#probe) {
      if (said.ev === 'hub' && said.id === this.#probe.id) {
        this.#probe.resolve(withoutId(said));
      }
      return;   // anything before the answer is old news
    }
    if (!this.#ready) return;

    if (said.ev === 'hub') this.#gotReport(withoutId(said));
    if (said.id !== undefined) this.#gotAnswer(said);
    if (said.ev === 'espnow') {
      const { from, rssi, message: text, auth = 'none' } = said;
      for (const fn of this.#listeners) {
        fn({ from, rssi, message: text, auth });
      }
    }
  }

  /**
   * Queues one request: `<pipe> id=<n> <rest>`.
   *
   * @param {string} pipe
   * @param {string} rest
   * @returns {Promise<object>} the answer
   */
  #request (pipe, rest) {
    if (!this.#ready) return Promise.reject(lostError$2());
    return new Promise((resolve, reject) => {
      this.#queue.push({ pipe, rest, resolve, reject });
      this.#pump();
    });
  }

  // Sends waiting requests while the hub has room for them.
  #pump () {
    const room = this.#report?.queue > 0 ? this.#report.queue : 1;
    while (this.#ready && this.#queue.length > 0 &&
           this.#waiting.size < room) {
      const { pipe, rest, resolve, reject } = this.#queue.shift();
      const id = this.#nextId++;
      const timer = this.#clock.setTimeout(() => this.#timedOut(id),
        ANSWER_MS);
      this.#waiting.set(id, { resolve, reject, timer });
      this.#link.writeLine(`${pipe} id=${id} ${rest}`)
        .catch(() => this.#settle(id, null, lostError$2()));
    }
  }

  // An answer arrived for a request.
  #gotAnswer (answer) {
    this.#missed = 0;
    if (answer.ev === 'error') {
      const error = new Error(`The hub said: ${answer.error}`);
      error.code = 'hub-error';
      error.hubError = answer.error;
      this.#settle(answer.id, null, error);
    } else {
      this.#settle(answer.id, answer, null);
    }
  }

  // No answer in time: give up on that request, and watch for a pattern.
  #timedOut (id) {
    const error = new Error('The hub did not answer');
    error.code = 'no-answer';
    this.#settle(id, null, error, false);
    this.#missed++;
    if (this.#missed >= MISSED_LIMIT) {
      this.#missed = 0;
      this.#onTrouble('no-answer');
    }
  }

  // Finishes one request, freeing its place for the next.
  #settle (id, answer, error, clearTimer = true) {
    const waiting = this.#waiting.get(id);
    if (!waiting) return;
    this.#waiting.delete(id);
    if (clearTimer) this.#clock.clearTimeout(waiting.timer);
    if (error) waiting.reject(error);
    else waiting.resolve(answer);
    this.#pump();
  }

  // A report came, asked for or not. A shorter uptime means it restarted.
  #gotReport (report) {
    const before = this.#report;
    this.#report = report;
    const restarted = before && report.uptime < before.uptime;
    if (restarted) this.#failAll();   // their answers will never come
    if (restarted || !sameReport(before, report)) this.#onChange(restarted);
  }

  // Fails every request in flight and waiting, with code 'lost'.
  #failAll () {
    for (const { reject, timer } of this.#waiting.values()) {
      this.#clock.clearTimeout(timer);
      reject(lostError$2());
    }
    this.#waiting.clear();
    for (const { reject } of this.#queue.splice(0)) reject(lostError$2());
  }
}


/**
 * What the hub said, without its id.
 *
 * @param {object} said
 * @returns {object}
 */
function withoutId ({ id, ...rest }) {
  return rest;
}


/**
 * Whether two reports say the same, apart from the numbers that always
 * move (uptime, dropped).
 *
 * @param {object|null} a
 * @param {object} b
 * @returns {boolean}
 */
function sameReport (a, b) {
  if (!a) return false;
  const { uptime: _a, dropped: _b, ...restA } = a;
  const { uptime: _c, dropped: _d, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}


/**
 * The error for a request that can't be sent, or won't be answered,
 * because the hub went away.
 *
 * @returns {Error} with code 'lost'
 */
function lostError$2 () {
  const error = new Error('The hub is not connected');
  error.code = 'lost';
  return error;
}

/**
 * Emitter.mjs: a tiny event emitter, for on() and off().
 *
 * Why our own, instead of the browser's built-in EventTarget? It's only a few
 * lines, it hands each listener the payload itself (no event.detail to unwrap),
 * and it sends a listener's mistake to the SDK's own "error" event, where a
 * page is already listening, rather than to the browser console where nobody
 * may look.
 *
 * An event is a named moment the SDK tells your page about: "hub-changed",
 * "device-changed", "device-event". You listen with on(name, fn) and stop
 * with off(name, fn); the SDK calls every listener with one payload object.
 *
 * A listener that throws doesn't stop the others. Its error is passed on as
 * an "error" event, so a bug in one part of a page can't break the rest.
 */

class Emitter {
  #listeners = new Map();

  /**
   * Starts calling fn whenever the event happens.
   *
   * @param {string} event
   * @param {function(object): void} fn
   */
  on (event, fn) {
    if (typeof fn !== 'function') throw new TypeError('on() needs a function');
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(fn);
  }

  /**
   * Stops calling fn for the event.
   *
   * @param {string} event
   * @param {function(object): void} fn
   */
  off (event, fn) {
    this.#listeners.get(event)?.delete(fn);
  }

  /**
   * Calls every listener for the event with the payload.
   *
   * @param {string} event
   * @param {object} payload
   */
  emit (event, payload) {
    const listeners = [...(this.#listeners.get(event) ?? [])];
    if (event === 'error' && listeners.length === 0) {
      console.error(payload?.error ?? payload);   // don't lose errors
      return;
    }
    for (const fn of listeners) {
      try {
        fn(payload);
      } catch (error) {
        if (event === 'error') {
          console.error(error);   // an error listener failed: nowhere else
        } else {
          this.emit('error', { error, context: `a "${event}" listener` });
        }
      }
    }
  }
}

/**
 * Registry.mjs: the list of devices in a room, and what each was last told.
 *
 * Why a class of its own, instead of a plain list of devices? Because two
 * questions come up all the time: "which devices does this filter pick?" and
 * "what was each device last told?" (the refresh asks that every second).
 * Keeping both in one small place makes them easy to test. And it hands out
 * copies, never the records themselves, so a page that changes a device object
 * it was given can't quietly change what the SDK believes.
 *
 * - A device record describes one device. Some fields describe the device
 *   itself (id, plugin, name, type, tags, nickname, settings, data); others
 *   are live, as the SDK hears from the device (online, rssi, lastSeen,
 *   board, firmware, firmwareName, flash, reported). A page loads the
 *   first kind with loadDevices(), or the SDK learns them from the
 *   devices, by asking who's there.
 * - A filter picks devices: { type: 'led', tags: ['odd'] } means "LED strips
 *   tagged odd". Every field given must match, and every tag listed. {} picks
 *   every device.
 * - The latest state of a device is the last { seq, filter, values } sent to
 *   it. The refresh loop re-sends it, so a device that missed it catches up.
 *
 * Records handed out are copies, so a page can't change the registry by
 * accident.
 */

const SAVED_FIELDS = [
  'id', 'plugin', 'name', 'type', 'tags', 'nickname', 'settings', 'data',
];

class Registry {
  #records = new Map();   // id -> record
  #latest = new Map();    // id -> { seq, filter, values }

  /**
   * Replaces the list with saved records.
   *
   * @param {object[]} records each needs at least id, plugin and name
   * @throws {TypeError} a record missing one of those, or two with one name
   */
  load (records) {
    if (!Array.isArray(records)) {
      throw new TypeError('loadDevices needs a list');
    }
    const next = new Map();
    const names = new Set();
    for (const saved of records) {
      for (const field of ['id', 'plugin', 'name']) {
        if (typeof saved?.[field] !== 'string' || saved[field] === '') {
          throw new TypeError(`A device record needs a "${field}"`);
        }
      }
      if (names.has(saved.name)) {
        throw new TypeError(`Two devices are called "${saved.name}"`);
      }
      names.add(saved.name);
      next.set(saved.id, newRecord(saved));
    }
    this.#records = next;
    for (const id of this.#latest.keys()) {
      if (!next.has(id)) this.#latest.delete(id);
    }
  }

  /**
   * Adds a device, or replaces what's known about one already here (by
   * id), keeping its live fields.
   *
   * @param {object} saved needs id, plugin and name
   * @returns {object} a copy of the record
   * @throws {TypeError} if another device already has its name
   */
  put (saved) {
    for (const record of this.#records.values()) {
      if (record.name === saved.name && record.id !== saved.id) {
        throw new TypeError(`There's already a device called "${saved.name}"`);
      }
    }
    const before = this.#records.get(saved.id);
    const record = newRecord(saved);
    if (before) {
      for (const field of ['online', 'rssi', 'lastSeen', 'board', 'firmware',
        'firmwareName', 'flash', 'reported']) {
        record[field] = before[field];
      }
    }
    this.#records.set(saved.id, record);
    return structuredClone(record);
  }

  /**
   * Takes a device out of the list.
   *
   * @param {string} id
   * @returns {boolean} whether it was there
   */
  remove (id) {
    this.#latest.delete(id);
    return this.#records.delete(id);
  }

  // Copies of every record, live fields included.
  list () {
    return [...this.#records.values()].map(record => structuredClone(record));
  }

  /**
   * The saved part of every record: what a page should store.
   *
   * @returns {object[]}
   */
  saved () {
    return [...this.#records.values()].map(record => Object.fromEntries(
      SAVED_FIELDS.map(field => [field, structuredClone(record[field])])));
  }

  /**
   * @param {string} id
   * @returns {object|undefined} a copy of the record
   */
  byId (id) {
    const record = this.#records.get(id);
    return record && structuredClone(record);
  }

  /**
   * @param {string} name
   * @returns {object|undefined} a copy of the record
   */
  byName (name) {
    for (const record of this.#records.values()) {
      if (record.name === name) return structuredClone(record);
    }
    return undefined;
  }

  /**
   * The devices a filter picks.
   *
   * @param {{name?: string, type?: string, tags?: string[]}} filter
   * @returns {object[]} copies of the matching records
   */
  match (filter) {
    return [...this.#records.values()]
      .filter(record => matches(record, filter))
      .map(record => structuredClone(record));
  }

  /**
   * Records the state just sent to some devices, replacing what they had.
   *
   * @param {string[]} ids
   * @param {{seq: number, filter: object, values: object}} state
   */
  setLatest (ids, state) {
    for (const id of ids) this.#latest.set(id, state);
  }

  /**
   * The latest states, grouped: one entry per seq, with the devices that
   * still have it.
   *
   * @returns {{state: object, devices: object[]}[]}
   */
  latestGroups () {
    const groups = new Map();
    for (const [id, state] of this.#latest) {
      const record = this.#records.get(id);
      if (!record) continue;
      if (!groups.has(state.seq)) groups.set(state.seq, { state, devices: [] });
      groups.get(state.seq).devices.push(structuredClone(record));
    }
    return [...groups.values()];
  }

  /**
   * Changes a device's live fields.
   *
   * @param {string} id
   * @param {object} changes
   * @returns {object|undefined} a copy of the updated record
   */
  update (id, changes) {
    const record = this.#records.get(id);
    if (!record) return undefined;
    Object.assign(record, structuredClone(changes));
    return structuredClone(record);
  }
}


/**
 * A full record from saved fields, its live fields not yet known.
 *
 * @param {object} saved
 * @returns {object}
 */
function newRecord (saved) {
  return {
    id: saved.id,
    plugin: saved.plugin,
    name: saved.name,
    type: saved.type ?? null,
    tags: [...(saved.tags ?? [])],
    nickname: saved.nickname ?? null,
    paired: saved.paired === true,  // paired with this hub, so it signs
    settings: structuredClone(saved.settings ?? {}),
    data: structuredClone(saved.data ?? {}),
    online: false,
    rssi: null,
    lastSeen: null,
    board: null,
    firmware: null,
    firmwareName: null,
    flash: null,
    reported: {},
  };
}


/**
 * Whether a record matches a filter: every field given, every tag listed.
 *
 * @param {object} record
 * @param {{name?: string, type?: string, tags?: string[]}} filter
 * @returns {boolean}
 */
function matches (record, filter) {
  if (filter.name !== undefined && record.name !== filter.name) return false;
  if (filter.type !== undefined && record.type !== filter.type) return false;
  if (filter.tags !== undefined) {
    return filter.tags.every(tag => record.tags.includes(tag));
  }
  return true;
}

/**
 * seq.mjs: chooses sequence numbers.
 *
 * Every state the SDK sends carries a sequence number ("seq"). A device only
 * acts on a seq newer than the last one it applied.
 *
 * Why bother? The radio loses packets now and then, so the SDK sends every
 * state several times, and again every second. A device needs a way to tell
 * "new" from "I've already done this": otherwise a repeat would restart a
 * fade, and an old state arriving late could undo a newer one. A number that
 * only goes up does both jobs, because newer always means bigger.
 *
 * And why not simply count 1, 2, 3? Because the count would start over at 1
 * whenever the page reloads, and every device would then ignore the page as
 * old news. So the count is tied to the clock: a seq is the larger of "one
 * more than last time" and the number of tenths of a second since the start
 * of 2026. After a reload the clock has moved on, so the numbers keep rising
 * as long as a page averages under 10 states a second.
 *
 * How long does it last? A seq can go up to 999,999,999,999 (the largest
 * whole number a message may carry), which at ten a second is about 3,000
 * years. Devices keep it in a 64-bit number, so nobody running a room in
 * 2050 has to think about it.
 */

// The moment seq counts from: 2026-01-01 00:00 UTC.
const SEQ_EPOCH = Date.UTC(2026, 0, 1);

// The largest seq: the largest whole number a message may carry.
const MAX_SEQ = 999999999999;


/**
 * The next sequence number.
 *
 * @param {number} now the time, in milliseconds since 1970 (Date.now())
 * @param {number} [last] the last seq handed out, if any
 * @returns {number} a whole number from 0 to 999,999,999,999
 * @throws {RangeError} if they have run out (in about the year 5200)
 */
function nextSeq (now, last = -1) {
  const fromClock = Math.max(0, Math.floor((now - SEQ_EPOCH) / 100));
  const seq = Math.max(fromClock, last + 1);
  if (seq > MAX_SEQ) {
    throw new RangeError('Sequence numbers have run out');
  }
  return seq;
}

/**
 * message.mjs: turns plain JavaScript objects into messages, and back.
 *
 * Scene Machine devices (LED strips, candles, props) are told what to do with
 * short messages sent over radio, USB or a plain serial cable. A few words:
 *
 * - A message: one piece of text, written like a web address's query string,
 *   without the "?": key=value pairs joined by &, such as
 *     seq=1042&toTags=odd&color=ff3300&effect=flame
 *   A message is at most 195 bytes, so it fits one radio packet. The
 *   "message format" is its agreed shape, so every device understands every
 *   sender.
 * - A state: what a device should look like now, given as keys and values
 *   ({ effect: 'flame', color: '#ff3300' }).
 * - A filter: which devices a message is for, by name, type or tags. In a
 *   message it becomes toName, toType and toTags; no filter means every
 *   device.
 * - seq: a sequence number on every state, always rising, so a device can
 *   ignore repeats and old news.
 * - Reserved keys: the keys used for this bookkeeping (seq, the filter, acks,
 *   events), which a state can't use for its own values.
 *
 * There are two layers:
 * - encodeMessage() and decodeMessage() work on flat objects. They hold every
 *   rule of the format, and the shared test vectors (docs/test-vectors/)
 *   check them.
 * - toMessage() and fromMessage() are the friendlier wrappers the rest of the
 *   SDK uses: a seq, a filter and values in, the same shape out.
 *
 * Why two layers? The flat one is the contract every device in every
 * language must agree on, so it's kept small and tested to the letter; the
 * friendly one is just convenience for JavaScript, and can change without
 * touching a single device.
 *
 * And why refuse odd characters instead of escaping them, the way web
 * addresses do (%20 for a space)? Because the other end is often a tiny chip
 * with very little memory. A rule simple enough to check in a few lines of
 * code, with nothing to unescape, is one less way for a device to misread a
 * command. So nothing here escapes or guesses: a value that can't be written
 * exactly is refused with a TypeError, and a message that would be too long
 * with a RangeError, loudly, before it's sent.
 *
 * The full rules: docs/MESSAGE_FORMAT.md.
 */

// The most bytes a message may have: one ESP-NOW payload.
const MAX_MESSAGE = 195;

// Keys the SDK and devices use for their own bookkeeping, in the order a
// message lists them.
const RESERVED = Object.freeze([
  'seq', 'toName', 'toType', 'toTags', 'ack', 'evt', 'es', 'rep', 'got',
]);

// Reserved keys whose values are counters: whole numbers, 0 or more.
const INTEGER_KEYS = new Set(['seq', 'ack', 'es', 'got']);

// Reserved keys whose values are names: strings, or for toTags a list.
const NAME_KEYS = new Set(['toName', 'toType', 'toTags', 'evt']);

// The largest counter, so messages stay short and devices can use 64 bits.
const MAX_COUNTER = 999999999999;
const MAX_MAGNITUDE = 1e12;

const KEY = /^[A-Za-z][A-Za-z0-9]{0,11}$/;
const STRING = /^[A-Za-z0-9._-]+$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const KELVIN$1 = /^(\d+(?:\.\d+)?)K$/i;
const PERCENT = /^(-?\d+(?:\.\d+)?)%$/;
const MESSAGE_CHARS = /^[A-Za-z0-9._\-=&,%]+$/;

// Numbers as encodeMessage writes them; never '-0', which it never writes.
const CANONICAL_NUMBER = /^(?!-0$)-?(0|[1-9]\d*)(\.\d*[1-9])?$/;


/**
 * Turns a flat object into a message.
 *
 * Keys come out in a fixed order (reserved keys first, in RESERVED order,
 * then the rest sorted by character code), so the same object always gives
 * the same message. Null, undefined and empty arrays are left out.
 *
 * @param {Object<string, *>} flat
 * @returns {string}
 * @throws {TypeError} a key or value the format can't express
 * @throws {RangeError} the message would be longer than MAX_MESSAGE
 */
function encodeMessage (flat) {
  if (!isPlainObject(flat)) {
    throw new TypeError('encodeMessage needs a plain object');
  }
  const keys = Object.keys(flat);
  for (const key of keys) {
    if (!KEY.test(key)) {
      throw new TypeError(`Bad key "${key}": letters and digits, ` +
        'starting with a letter, at most 12');
    }
  }
  const reserved = RESERVED.filter(key => keys.includes(key));
  const others = keys.filter(key => !RESERVED.includes(key)).sort();

  const parts = [];
  for (const key of [...reserved, ...others]) {
    const text = encodeValue(key, flat[key]);
    if (text !== undefined) parts.push(`${key}=${text}`);
  }
  if (parts.length === 0) {
    throw new TypeError('A message needs at least one key with a value');
  }

  const message = parts.join('&');
  if (message.length > MAX_MESSAGE) {
    throw new RangeError(`Message is ${message.length} bytes, ` +
      `over the ${MAX_MESSAGE} allowed: ${message}`);
  }
  return message;
}


/**
 * Turns a message into a flat object.
 *
 * A value containing commas becomes an array. Canonical numbers become
 * numbers, except in the name keys (toName, toType, toTags, evt), which are
 * always strings; everything else stays a string.
 *
 * @param {string} message
 * @returns {Object<string, (string|number|Array<string|number>)>}
 * @throws {TypeError} a malformed message
 * @throws {RangeError} a message longer than MAX_MESSAGE
 */
function decodeMessage (message) {
  if (typeof message !== 'string') {
    throw new TypeError('decodeMessage needs a string');
  }
  if (message.length > MAX_MESSAGE) {
    throw new RangeError(`Message is ${message.length} bytes, ` +
      `over the ${MAX_MESSAGE} allowed`);
  }
  if (message === '') throw new TypeError('Empty message');
  if (!MESSAGE_CHARS.test(message)) {
    throw new TypeError(
      `Message has a character the format never uses: ${message}`);
  }

  const flat = {};
  for (const part of message.split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0) throw new TypeError(`Part without "=": "${part}"`);
    const key = part.slice(0, eq);
    const text = part.slice(eq + 1);
    if (!KEY.test(key)) throw new TypeError(`Bad key "${key}"`);
    if (Object.hasOwn(flat, key)) {
      throw new TypeError(`Duplicate key "${key}"`);
    }
    if (text === '' || text.includes('=')) {
      throw new TypeError(`Bad value for "${key}": "${text}"`);
    }
    flat[key] = text.includes(',')
      ? text.split(',').map(item => decodeItem(key, item))
      : decodeItem(key, text);
  }
  return flat;
}


/**
 * Builds the message for one state.
 *
 * @example
 * toMessage({ seq: 1042, filter: { tags: ['odd'] },
 *   values: { effect: 'flame' } })
 * // -> 'seq=1042&toTags=odd&effect=flame'
 *
 * @param {object} parts
 * @param {number} parts.seq the state's sequence number
 * @param {{name?: string, type?: string, tags?: string[]}} [parts.filter]
 *   whom it's for; {} is every device
 * @param {Object<string, *>} [parts.values] the state's keys and values
 * @param {boolean} [parts.ack] ask each device for a "got it"
 * @returns {string}
 * @throws {TypeError|RangeError} as encodeMessage, or a bad filter, or a
 *   reserved key in values
 */
function toMessage (
  { seq, filter = {}, values = {}, ack = false } = {},
) {
  if (seq === undefined || seq === null) {
    throw new TypeError('toMessage needs a seq');
  }
  if (!isPlainObject(filter)) throw new TypeError('filter must be an object');
  if (!isPlainObject(values)) throw new TypeError('values must be an object');
  for (const field of Object.keys(filter)) {
    if (!['name', 'type', 'tags'].includes(field)) {
      throw new TypeError(`Unknown filter field "${field}"`);
    }
  }
  for (const key of Object.keys(values)) {
    if (RESERVED.includes(key)) {
      throw new TypeError(`"${key}" is reserved and can't be a value`);
    }
  }

  const flat = { seq };
  if (filter.name !== undefined) flat.toName = filter.name;
  if (filter.type !== undefined) flat.toType = filter.type;
  if (filter.tags !== undefined) {
    if (!Array.isArray(filter.tags)) {
      throw new TypeError('filter.tags must be an array, like ["odd"]');
    }
    if (filter.tags.length === 0) {
      throw new TypeError('filter.tags is empty; ' +
        'leave it out to reach every device');
    }
    flat.toTags = [...new Set(filter.tags)].sort();
  }
  if (ack) flat.ack = 1;
  return encodeMessage({ ...flat, ...values });
}


/**
 * Reads a message into the same shape toMessage takes, plus any other
 * reserved keys present (evt, es, rep, got). Works for messages from devices
 * too.
 *
 * @example
 * fromMessage('evt=solved&es=3071&tries=4')
 * // -> { evt: 'solved', es: 3071, filter: {}, values: { tries: 4 } }
 *
 * @param {string} message
 * @returns {{
 *   filter: {name?: string, type?: string, tags?: string[]},
 *   values: Object<string, *>,
 *   seq?: number, ack?: number, evt?: string, es?: number, rep?: *,
 *   got?: number
 * }}
 */
function fromMessage (message) {
  const flat = decodeMessage(message);
  const result = { filter: {}, values: {} };
  for (const [key, value] of Object.entries(flat)) {
    if (key === 'toName') result.filter.name = value;
    else if (key === 'toType') result.filter.type = value;
    else if (key === 'toTags') {
      result.filter.tags = Array.isArray(value) ? value : [value];
    } else if (RESERVED.includes(key)) result[key] = value;
    else result.values[key] = value;
  }
  return result;
}


/**
 * The text for one value, or undefined to leave the key out.
 *
 * @param {string} key
 * @param {*} value
 * @returns {string|undefined}
 */
function encodeValue (key, value) {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    if (key !== 'toTags' && NAME_KEYS.has(key)) {
      throw new TypeError(`"${key}" takes one name, not a list`);
    }
    if (INTEGER_KEYS.has(key)) {
      throw new TypeError(`"${key}" takes one number, not a list`);
    }
    return value.map(item => {
      if (item === null || item === undefined) {
        throw new TypeError(`"${key}" has an empty item`);
      }
      if (Array.isArray(item)) {
        throw new TypeError(`"${key}" has a list inside a list`);
      }
      return encodeItem(key, item);
    }).join(',');
  }
  return encodeItem(key, value);
}


/**
 * The text for one value or list item.
 *
 * @param {string} key
 * @param {*} item
 * @returns {string}
 */
function encodeItem (key, item) {
  if (INTEGER_KEYS.has(key)) {
    if (!Number.isInteger(item) || item < 0 || item > MAX_COUNTER) {
      throw new TypeError(
        `"${key}" must be a whole number from 0 to ${MAX_COUNTER}`);
    }
    return String(item);
  }
  if (NAME_KEYS.has(key)) {
    if (typeof item !== 'string' || !STRING.test(item)) {
      throw new TypeError(
        `"${key}" must be a name: letters, digits, ".", "_" and "-"`);
    }
    return item;
  }
  if (typeof item === 'boolean') return item ? '1' : '0';
  if (typeof item === 'number') return formatNumber(key, item);
  if (typeof item === 'string') return encodeString(key, item);
  throw new TypeError(`"${key}" can't be sent: ${typeof item}`);
}


/**
 * A string value: a color, a white, a percentage, or a plain string.
 *
 * @param {string} key
 * @param {string} text
 * @returns {string}
 */
function encodeString (key, text) {
  if (text.startsWith('#')) {
    if (!COLOR.test(text)) {
      throw new TypeError(`"${key}": a color is "#rrggbb", got "${text}"`);
    }
    return text.slice(1).toLowerCase();
  }
  const kelvin = KELVIN$1.exec(text);
  if (kelvin) {
    const k = Number(kelvin[1]);
    if (!Number.isInteger(k) || k < 1000 || k > 10000) {
      throw new TypeError(`"${key}": a white is a whole number of kelvin ` +
        `from 1000K to 10000K, got "${text}"`);
    }
    return `${k}k`;
  }
  const percent = PERCENT.exec(text);
  if (percent) {
    const p = Number(percent[1]);
    if (p < 0 || p > 100) {
      throw new TypeError(
        `"${key}": a percentage is 0% to 100%, got "${text}"`);
    }
    return `${trimDecimals(p.toFixed(2))}%`;
  }
  if (!STRING.test(text)) {
    throw new TypeError(`"${key}": "${text}" has a character the format ` +
      'can\'t send (letters, digits, ".", "_" and "-" only)');
  }
  return text;
}


/**
 * A number in canonical form: at most 3 decimals, no exponent, no trailing
 * zeros, never "-0".
 *
 * @param {string} key
 * @param {number} n
 * @returns {string}
 */
function formatNumber (key, n) {
  if (!Number.isFinite(n)) {
    throw new TypeError(`"${key}" must be a finite number`);
  }
  if (Math.abs(n) >= MAX_MAGNITUDE) {
    throw new TypeError(`"${key}" is too large: ${n}`);
  }
  return trimDecimals(n.toFixed(3));
}


/**
 * Drops trailing zeros (and a bare point) from a toFixed() result, and turns
 * "-0" into "0".
 *
 * @param {string} text
 * @returns {string}
 */
function trimDecimals (text) {
  let out = text.includes('.')
    ? text.replace(/0+$/, '').replace(/\.$/, '')
    : text;
  if (out === '-0') out = '0';
  return out;
}


/**
 * One decoded value or list item.
 *
 * @param {string} key
 * @param {string} text
 * @returns {string|number}
 */
function decodeItem (key, text) {
  if (text === '') throw new TypeError(`"${key}" has an empty item`);
  if (NAME_KEYS.has(key)) return text;   // names are always strings, even "12"
  return CANONICAL_NUMBER.test(text) ? Number(text) : text;
}


/**
 * @param {*} value
 * @returns {boolean} whether value is a plain object (not null, an array or
 *   a class instance)
 */
function isPlainObject (value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Room.mjs: the heart of the SDK, everything SceneMachine does.
 *
 * SceneMachine (js/SceneMachine.mjs) is the public class a page creates; it
 * hands every call to a Room.
 *
 * Why two classes instead of one? So the code can be tested without any
 * hardware. A Room is handed its hub and its clock instead of making them, so
 * a test can give it pretend ones (js/tests/fakes/) and check exactly what it
 * would have sent, and when. SceneMachine builds the real hub and clock and
 * passes every call through, so the public class needs no test-only options.
 *
 * The words it uses:
 * - The hub: the board on USB that reaches the devices. To the SDK it's a set
 *   of pipes (hub.espnow, ...); plugins send through them. It can be missing
 *   or unplugged (hub.connected false): states set meanwhile are delivered
 *   when it connects.
 * - A state: what a device should look like now, as keys and values
 *   ({ effect: 'flame' }). Each new state replaces the device's whole
 *   previous one. fade (milliseconds to blend into it) belongs to the change
 *   and is sent only the first time.
 * - seq: the number every state carries (js/internal/seq.mjs).
 * - The refresh: about once a second, every device's latest state is sent
 *   again with its original seq. Devices that have it ignore it; devices that
 *   missed it catch up. That's why a lost radio packet doesn't matter.
 * - A plugin: the code for one family of devices (js/plugins/).
 * - Setting up: finding devices (discover), making one blink (identify),
 *   claiming it for the room (addDevice), changing its name, tags or
 *   settings (updateDevice) and letting it go (removeDevice). Our devices
 *   keep all of that themselves, so when a hub connects, the room asks
 *   who's there, and the devices paired with this hub are the room.
 */


// The longest name, and list of tags, a device keeps.
const MAX_NAME = 32;
const MAX_TAGS = 64;

class Room {
  #events = new Emitter();
  #registry = new Registry();
  #plugins = new Map();   // plugin id -> plugin
  #hub = null;
  #clock;
  #refreshMs;
  #discoverOnConnect;
  #timer = null;
  #lastSeq = -1;

  /**
   * @param {object} options
   * @param {object} [options.hub] the hub's pipes, if one is connected
   * @param {object} options.clock now, setTimeout, clearTimeout, sleep
   * @param {object[]} [options.plugins] plugin instances
   * @param {number} [options.refreshMs] how often to re-send; 0 turns it off
   * @param {boolean} [options.discoverOnConnect] ask who's there whenever
   *   a hub connects, to learn the room's devices from them
   */
  constructor ({
    hub = null, clock, plugins = [], refreshMs = 1000,
    discoverOnConnect = false,
  }) {
    if (!clock) throw new TypeError('Room needs a clock');
    this.#clock = clock;
    this.#refreshMs = refreshMs;
    this.#discoverOnConnect = discoverOnConnect;
    for (const plugin of plugins) {
      const id = plugin?.constructor?.id;
      if (typeof id !== 'string' || id === '') {
        throw new TypeError('A plugin needs a static id');
      }
      if (this.#plugins.has(id)) {
        throw new TypeError(`Two plugins have the id "${id}"`);
      }
      this.#plugins.set(id, plugin);
    }
    if (hub) this.attachHub(hub);
    this.#scheduleRefresh();
  }

  /**
   * Connects a hub: plugins start listening to it, and the next refresh
   * delivers every latest state.
   *
   * @param {object} hub
   */
  attachHub (hub) {
    this.#hub = hub;
    const room = {
      known: id => this.#registry.byId(id) !== undefined,
      pairedHere: id => this.#registry.byId(id)?.paired === true,
      heard: (id, rssi) => this.#heard(id, rssi),
      event: (id, event, values) => this.#deviceEvent(id, event, values),
      report: (id, values) => this.#report(id, values),
      setUp: found => this.#setUp(found),
      error: (error, context) => this.#error(error, context),
    };
    for (const plugin of this.#plugins.values()) {
      plugin.listen?.(hub, room);
    }
  }

  /**
   * Tells the page the hub connected, went away or changed
   * ("hub-changed"). On connecting, every latest state is sent at once,
   * without waiting for the next refresh.
   *
   * @param {{connected: boolean, hub: object|null, problem: string|null}}
   *   status
   */
  hubChanged (status) {
    this.#events.emit('hub-changed', status);
    if (!status.connected) return;
    this.#refresh();
    if (this.#discoverOnConnect) {
      this.discover().catch(error => {
        if (error?.code !== 'lost') this.#error(error, 'asking who\'s there');
      });
    }
  }

  // Stops the refresh loop. A stopped Room still sends states it's given.
  stop () {
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#refreshMs = 0;
  }

  /**
   * @param {string} event
   * @param {function(object): void} fn
   */
  on (event, fn) {
    this.#events.on(event, fn);
  }

  /**
   * @param {string} event
   * @param {function(object): void} fn
   */
  off (event, fn) {
    this.#events.off(event, fn);
  }

  /**
   * Replaces the device list with saved records. Fires no event.
   *
   * @param {object[]} records
   */
  loadDevices (records) {
    this.#registry.load(records);
  }

  // Copies of every device record, live fields included.
  get devices () {
    return this.#registry.list();
  }

  /**
   * @param {string} name
   * @returns {object|undefined}
   */
  device (name) {
    return this.#registry.byName(name);
  }

  /**
   * Sends a state to the devices a filter picks, remembers it, and refreshes
   * it. Fire and forget: errors while sending go to the "error" event.
   *
   * @param {object} filter
   * @param {Object<string, *>} values
   * @throws {TypeError|RangeError} a value or filter a message can't carry
   */
  set (filter = {}, values = {}) {
    const { seq, devices, fade, rest } = this.#prepare(filter, values);
    for (const [plugin, group] of this.#byPlugin(devices)) {
      if (!this.#canSend(plugin)) continue;
      this.#apply(plugin, group, rest, { seq, filter, fade, confirm: false });
    }
  }

  /**
   * As set(), then waits for every matching device to say it got it.
   *
   * @param {object} filter
   * @param {Object<string, *>} values
   * @param {{timeoutMs?: number}} [options]
   * @returns {Promise<{confirmed: string[]}>} names of the devices
   * @throws {Error} with .missing: the names that never answered
   */
  async setConfirmed (filter = {}, values = {}, { timeoutMs = 2000 } = {}) {
    const { seq, devices, fade, rest } = this.#prepare(filter, values);
    if (devices.length === 0) {
      throw missingError([], 'No devices match that filter');
    }
    const groups = [...this.#byPlugin(devices)];
    const hubless = groups.filter(([plugin]) => !this.#canSend(plugin));
    if (hubless.length > 0) {
      throw missingError(hubless.flatMap(([, group]) => group)
        .map(d => d.name), 'No hub is connected');
    }
    const confirmedIds = new Set();
    await Promise.all(groups.map(
      async ([plugin, group]) => {
        const result = await plugin.apply(this.#hub, group, rest, {
          seq, filter, fade, confirm: true, timeoutMs, clock: this.#clock,
        });
        for (const id of result?.confirmed ?? []) confirmedIds.add(id);
      }));
    const missing = devices.filter(d => !confirmedIds.has(d.id));
    if (missing.length > 0) {
      throw missingError(missing.map(d => d.name),
        `No answer from ${missing.map(d => d.name).join(', ')}`);
    }
    return { confirmed: devices.map(d => d.name) };
  }

  /**
   * Asks every plugin that can for the devices in range, in this room or
   * not. The ones paired with this hub join the device list (or are
   * updated in it), and ones another room has taken leave it.
   *
   * @param {{timeoutMs?: number}} [options]
   * @returns {Promise<object[]>} what each device said of itself: { id,
   *   plugin, nickname, name, type, tags, settings, board, firmware,
   *   paired: 'here' | 'other' | 'none', room }
   */
  async discover ({ timeoutMs } = {}) {
    if (!this.#hubReady()) throw lostError$1();
    const found = [];
    for (const plugin of this.#plugins.values()) {
      if (!plugin.discover) continue;
      const theirs = await plugin.discover(this.#hub,
        { timeoutMs, clock: this.#clock });
      for (const one of theirs) this.#setUp(one);
      found.push(...theirs);
    }
    return found;
  }

  /**
   * Puts new firmware on one device, through its plugin.
   *
   * @param {object} device a record, or what discover() found
   * @param {Uint8Array} image
   * @param {object} entry its manifest entry
   * @param {object} options { onProgress, downgrade }
   * @returns {Promise<void>}
   */
  async updateFirmware (device, image, entry, options = {}) {
    const plugin = this.#pluginFor(device, 'update');
    await plugin.update(this.#hubFor(plugin), device, image, entry,
      { ...options, clock: this.#clock });
  }

  /**
   * Makes a device blink, so a person can see which one it is.
   *
   * @param {object} device a device record, or what discover() found
   */
  async identify (device) {
    const plugin = this.#pluginFor(device, 'identify');
    await plugin.identify(this.#hubFor(plugin), device);
  }

  /**
   * Claims a found device for this room, and gives it a name, tags and
   * settings, which it keeps.
   *
   * @param {object} found what discover() found
   * @param {object} [changes] { name, tags, ...settings }; any left out
   *   stay as the device has them
   * @returns {Promise<object>} its device record
   * @throws {TypeError} a name another device has, or a bad value
   */
  async addDevice (found, changes = {}) {
    if (found.paired === 'other') {
      const error = new Error(`${found.name} belongs to another room ` +
        `(${found.room ?? 'no name'}). It can be added once it's in no room: ` +
        'unpaired by its own hub, or switched off and on 5 times.');
      error.code = 'paired-elsewhere';
      throw error;
    }
    const plugin = this.#pluginFor(found, 'pair');
    this.#checkName(changes.name, found.id);
    const { messageChanges, clear } = splitChanges(changes);
    settingsCheck(messageChanges);
    const hub = this.#hubFor(plugin);
    const room = this.#hub?.report?.room || undefined;
    const clock = this.#clock;
    this.#setUp(await plugin.pair(hub, found, { room, clock }));
    this.#setUp(await plugin.configure(hub, found, messageChanges,
      { keep: true, clear, clock }));
    const device = this.#registry.byId(found.id);
    if (!device) throw new Error(`${found.id} didn't join the room`);
    return device;
  }

  /**
   * Changes a device's name, tags or settings. They apply at once; with
   * keep (the default) the device also keeps them, and any changed before
   * without it, after a power cut. So a setup page can try a length out
   * with { keep: false }, then save it.
   *
   * @param {string} name
   * @param {object} changes { name, tags, ...settings }; tags [] clears them
   * @param {{keep?: boolean}} [options]
   * @returns {Promise<object>} its device record
   */
  async updateDevice (name, changes = {}, { keep = true } = {}) {
    const device = this.#registry.byName(name);
    if (!device) throw new TypeError(`There's no device called "${name}"`);
    const plugin = this.#pluginFor(device, 'configure');
    this.#checkName(changes.name, device.id);
    const { messageChanges, clear } = splitChanges(changes);
    settingsCheck(messageChanges);
    this.#setUp(await plugin.configure(this.#hubFor(plugin), device,
      messageChanges, { keep, clear, clock: this.#clock }));
    return this.#registry.byId(device.id);
  }

  /**
   * Gives every device paired here the room's new name, after the hub's
   * was changed. Devices that don't answer keep the old one, which only
   * another room's setup page would show.
   *
   * @param {string} room
   * @returns {Promise<string[]>} the names of devices that didn't answer
   */
  async renameRoom (room) {
    const missed = [];
    await Promise.all(this.#registry.list().map(async device => {
      const plugin = this.#plugins.get(device.plugin);
      if (typeof plugin?.renameRoom !== 'function') return;
      try {
        this.#setUp(await plugin.renameRoom(this.#hubFor(plugin), device,
          { room, clock: this.#clock }));
      } catch (error) {
        if (error.code !== 'no-answer' && error.code !== 'lost') throw error;
        missed.push(device.name);
      }
    }));
    return missed;
  }

  /**
   * Lets a device go: it leaves the room, and its settings are back to the
   * sketch's. One that doesn't answer (switched off, or reset and taken by
   * another room) leaves the list anyway, and unpaired comes back false:
   * if it's only off, it's still paired, and joins the list again the next
   * time it's heard.
   *
   * @param {string} name
   * @returns {Promise<{unpaired: boolean}>}
   */
  async removeDevice (name) {
    const device = this.#registry.byName(name);
    if (!device) throw new TypeError(`There's no device called "${name}"`);
    const plugin = this.#pluginFor(device, 'unpair');
    let unpaired = true;
    try {
      this.#setUp(await plugin.unpair(this.#hubFor(plugin), device,
        { clock: this.#clock }));
    } catch (error) {
      if (error.code !== 'no-answer') throw error;
      unpaired = false;
    }
    if (this.#registry.remove(device.id)) {
      this.#events.emit('devices-changed', { list: this.devices });
    }
    return { unpaired };
  }

  /**
   * Waits, on the SDK's clock.
   *
   * @param {number} ms
   * @returns {Promise<void>}
   */
  sleep (ms) {
    return this.#clock.sleep(ms);
  }

  /**
   * Checks a state, numbers it and records it as the latest for every
   * matching device.
   *
   * @returns {{seq: number, devices: object[], fade: *, rest: object}}
   */
  #prepare (filter, values) {
    toMessage({ seq: 0, filter, values });   // throws now if it can't be sent
    const { fade, ...rest } = values;
    const seq = nextSeq(this.#clock.now(), this.#lastSeq);
    this.#lastSeq = seq;
    const devices = this.#registry.match(filter);
    this.#registry.setLatest(devices.map(d => d.id),
      { seq, filter, values: rest });
    return { seq, devices, fade, rest };
  }

  /**
   * Splits devices by the plugin that owns them, skipping unknown plugins.
   *
   * @param {object[]} devices
   * @returns {Map<object, object[]>} plugin -> its devices
   */
  #byPlugin (devices) {
    const groups = new Map();
    for (const device of devices) {
      const plugin = this.#plugins.get(device.plugin);
      if (!plugin) continue;
      if (!groups.has(plugin)) groups.set(plugin, []);
      groups.get(plugin).push(device);
    }
    return groups;
  }

  // Calls a plugin's apply() without waiting; failures become "error" events.
  #apply (plugin, devices, values, options) {
    Promise.resolve()
      .then(() => plugin.apply(this.#hub, devices, values,
        { ...options, clock: this.#clock }))
      .catch(error => {
        // The hub went away mid-send: "hub-changed" already says so, and
        // the refresh delivers it once the hub is back.
        if (error?.code === 'lost') return;
        this.#error(error, `sending to ${devices.length} device(s) ` +
          `through the "${plugin.constructor.id}" plugin`);
      });
  }

  // Arranges the next refresh, unless refresh is off.
  #scheduleRefresh () {
    if (!(this.#refreshMs > 0)) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#refresh();
      this.#scheduleRefresh();
    }, this.#refreshMs);
  }

  // Re-sends every latest state, once per seq, with its original filter.
  #refresh () {
    for (const { state, devices } of this.#registry.latestGroups()) {
      for (const [plugin, group] of this.#byPlugin(devices)) {
        if (!plugin.constructor.refresh || !this.#canSend(plugin)) continue;
        this.#apply(plugin, group, state.values,
          { seq: state.seq, filter: state.filter, confirm: false });
      }
    }
  }

  // Whether there's a hub to send through. A hub without a connected
  // property (the tests' FakeHub) is always there.
  #hubReady () {
    return this.#hub !== null && this.#hub.connected !== false;
  }

  // Whether a plugin can send now: a hub is there, or it needs none (a
  // simulator, or a brand reached over the network, says static needsHub =
  // false, and gets hub as null).
  #canSend (plugin) {
    return plugin.constructor.needsHub === false || this.#hubReady();
  }

  /**
   * A device said who it is and how it's set: one paired here joins the
   * list or is brought up to date, and one another room took leaves it.
   * (One paired with no room stays, if the page loaded it itself.)
   * "devices-changed" fires only if something changed.
   */
  #setUp (found) {
    const before = this.#registry.byId(found.id);
    if (found.paired === 'other') {
      if (before && this.#registry.remove(found.id)) {
        this.#events.emit('devices-changed', { list: this.devices });
      }
      return;
    }
    if (found.paired !== 'here') return;
    const { id, plugin, name, type, tags, nickname, settings } = found;
    const saved = { id, plugin, name, type, tags, nickname, settings,
      paired: true, data: before?.data ?? {} };
    const live = {
      board: found.board ?? null,
      firmware: found.firmware ?? null,
      firmwareName: found.firmwareName ?? null,
      flash: found.flash ?? null,
    };
    const same = before && JSON.stringify(savedOf(before)) ===
      JSON.stringify(savedOf(saved)) &&
      Object.entries(live).every(([key, value]) => before[key] === value);
    if (same) return;
    try {
      this.#registry.put(saved);
      this.#registry.update(id, live);
    } catch (error) {
      this.#error(error, `adding ${id}`);
      return;
    }
    this.#events.emit('devices-changed', { list: this.devices });
  }

  // The plugin for a device, if it can do what's asked.
  #pluginFor (device, method) {
    const plugin = this.#plugins.get(device?.plugin);
    if (!plugin) throw new TypeError(`No plugin "${device?.plugin}"`);
    if (typeof plugin[method] !== 'function') {
      throw new TypeError(`The "${device.plugin}" plugin can't ${method}`);
    }
    return plugin;
  }

  // The hub to hand a plugin: none for one that needs none.
  #hubFor (plugin) {
    if (plugin.constructor.needsHub === false) return null;
    if (!this.#hubReady()) throw lostError$1();
    return this.#hub;
  }

  // Refuses a new name another device already has.
  #checkName (name, id) {
    if (name === undefined) return;
    const other = this.#registry.byName(name);
    if (other && other.id !== id) {
      throw new TypeError(`There's already a device called "${name}"`);
    }
  }

  // A device was heard from: it's online, with this signal strength.
  #heard (id, rssi) {
    const changes = { online: true, lastSeen: this.#clock.now() };
    if (rssi !== undefined) changes.rssi = rssi;
    const device = this.#registry.update(id, changes);
    if (device) this.#events.emit('device-changed', { device, changes });
  }

  // A device signalled that something happened.
  #deviceEvent (id, event, values) {
    const device = this.#registry.byId(id);
    if (device) this.#events.emit('device-event', { device, event, values });
  }

  // A device reported how things are now; it replaces the last report.
  #report (id, values) {
    const changes = { reported: values };
    const device = this.#registry.update(id, changes);
    if (device) this.#events.emit('device-changed', { device, changes });
  }

  // Something failed in the background, with nothing to reject.
  #error (error, context) {
    this.#events.emit('error', { error, context });
  }
}


/**
 * An Error carrying the names of devices that didn't answer.
 *
 * @param {string[]} missing
 * @param {string} message
 * @returns {Error}
 */
function missingError (missing, message) {
  const error = new Error(message);
  error.missing = missing;
  return error;
}


/**
 * Splits a device's changes into what goes in its messages and the
 * settings to clear: tags [] can't be sent, so it clears them instead.
 *
 * @param {object} changes
 * @returns {{messageChanges: object, clear: string[]}}
 */
function splitChanges (changes) {
  const messageChanges = { ...changes };
  const clear = [];
  if (Array.isArray(changes.tags) && changes.tags.length === 0) {
    delete messageChanges.tags;
    clear.push('tags');
  }
  return { messageChanges, clear };
}


/**
 * Checks a name and tags follow the rule for names, as toMessage does for
 * filters, so a device can't be given one that can't be reached, and that
 * they fit what a device keeps: a name of 32 characters, tags of 64 in all
 * (SM_MAX_NAME and SM_MAX_TAGS in the Arduino library).
 *
 * @param {object} changes
 * @throws {TypeError} a name or tag that isn't one
 * @throws {RangeError} one too long
 */
function settingsCheck (changes) {
  const filter = {};
  if (changes.name !== undefined) filter.name = changes.name;
  if (changes.tags !== undefined) filter.tags = changes.tags;
  toMessage({ seq: 0, filter, values: {} });
  if (filter.name?.length > MAX_NAME) {
    throw new RangeError(`A name is at most ${MAX_NAME} characters`);
  }
  if (filter.tags?.join(',').length > MAX_TAGS) {
    throw new RangeError(`Tags are at most ${MAX_TAGS} characters in all, ` +
      'with their commas');
  }
}


/**
 * The parts of a record a device keeps, to tell whether it changed.
 *
 * @param {object} record
 * @returns {object}
 */
function savedOf ({
  id, plugin, name, type, tags, nickname, settings, paired,
}) {
  return { id, plugin, name, type, tags, nickname, settings, paired };
}


/**
 * The error for setting up a device with no hub to reach it through.
 *
 * @returns {Error} with code 'lost'
 */
function lostError$1 () {
  const error = new Error('The hub is not connected');
  error.code = 'lost';
  return error;
}

/**
 * SerialLink.mjs: one open serial port, as lines of text in and out.
 *
 * WebSerial, the browser's way to talk to a USB serial port, hands over
 * raw bytes in whatever chunks they arrive: half a line, or three and a
 * bit. This class turns that into whole lines, and back.
 *
 * A few words:
 * - Port: a SerialPort object from navigator.serial, standing for one board
 *   on USB. Once its board is unplugged, the object is dead for good;
 *   plugging the board back in gives a new one (docs/HUB.md, "What WebSerial
 *   actually does").
 * - Stream: how WebSerial gives the bytes: port.readable to read,
 *   port.writable to write. Only one reader and one writer may hold each at
 *   a time; holding one is called a "lock".
 * - Lost: the board went away while open (unplugged, or crashed), and
 *   reading failed.
 *
 * Why so careful about closing? A port that isn't closed properly stays
 * locked: the next open() fails, and the hub looks "busy" until the page
 * is reloaded. So close() cancels the reader, releases both locks and
 * closes the port, ignoring each step's errors, and is safe to call twice.
 *
 * It never calls setSignals(): on ESP32 boards, changing DTR and RTS can
 * restart the chip (docs/HUB.md, "Notes for the USB link").
 */

class SerialLink {
  #port;
  #onLine;
  #onLost;
  #reader = null;
  #writer = null;
  #closed = false;
  #reading = null;

  /**
   * @param {object} port a SerialPort
   * @param {object} handlers
   * @param {function(string): void} handlers.onLine each whole line, with
   *   its newline (and any carriage return) removed
   * @param {function(Error): void} handlers.onLost called once if reading
   *   fails or ends before close()
   */
  constructor (port, { onLine, onLost }) {
    this.#port = port;
    this.#onLine = onLine;
    this.#onLost = onLost;
  }

  // The SerialPort this link is for.
  get port () {
    return this.#port;
  }

  /**
   * Opens the port and starts reading.
   *
   * @throws whatever port.open() throws (docs/HUB.md lists them)
   */
  async open () {
    await this.#port.open({ baudRate: 115200 });
    this.#reader = this.#port.readable.getReader();
    this.#writer = this.#port.writable.getWriter();
    this.#reading = this.#read();
  }

  /**
   * Sends one line; the newline is added here.
   *
   * @param {string} line
   */
  async writeLine (line) {
    if (this.#closed || !this.#writer) throw lostError();
    await this.#writer.write(new TextEncoder().encode(line + '\n'));
  }

  // Closes everything. Safe to call more than once, and after a loss.
  async close () {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.#reader?.cancel();
    } catch {
      // Already released or broken: nothing to cancel.
    }
    await this.#reading;
    try {
      this.#writer?.releaseLock();
    } catch {
      // Already released.
    }
    try {
      await this.#port.close();
    } catch {
      // Already closed, or the board is gone.
    }
  }

  // Reads until the port ends, handing over each whole line.
  async #read () {
    const decoder = new TextDecoder();
    let tail = '';
    let lostError = null;
    try {
      while (true) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        tail += decoder.decode(value, { stream: true });
        const lines = tail.split('\n');
        tail = lines.pop();
        for (const line of lines) this.#onLine(line.replace(/\r$/, ''));
      }
    } catch (error) {
      lostError = error;
    }
    try {
      this.#reader.releaseLock();
    } catch {
      // Already released.
    }
    if (!this.#closed) {
      this.#onLost(lostError ?? new Error('The port stopped reading'));
    }
  }
}


/**
 * The error for writing to a link that's closed.
 *
 * @returns {Error} with code 'lost'
 */
function lostError () {
  const error = new Error('The hub is not connected');
  error.code = 'lost';
  return error;
}

/**
 * UsbLink.mjs: finding the hub on USB, and staying connected to it.
 *
 * A page never has to think about USB ports. It calls sm.connect() once,
 * from a click, to pick the hub in the browser's chooser. After that, this
 * class finds the hub again by itself: when the page loads, when the hub is
 * plugged back in, and when another tab lets go of it.
 *
 * A few words:
 * - Permitted ports: the ports this page has been allowed to use before.
 *   The browser remembers them, and hands them over with getPorts().
 * - Search: opening each permitted port in turn and asking `hub status`,
 *   keeping the first one that answers like a hub (js/internal/Hub.mjs).
 * - Problem: why there's no hub right now, as a short code a page can show
 *   (js/README.md, "Connecting"): busy, none, not-a-hub, lost, cancelled,
 *   no-usb, no-answer.
 *
 * Why open every port, instead of the first one like the old software did?
 * Because the first one may not be the hub. The browser can't tell boards
 * apart before they're opened: every C3, C6 and S3 on its built-in port
 * looks exactly the same to it. And it remembers boards that aren't hubs at
 * all, like a candle that was once flashed from this page. Asking each one
 * is the only way to be sure (docs/HUB.md, "What WebSerial actually does").
 *
 * And why the retry when it's busy? A hub open in another tab can't be
 * opened here. When that tab closes, the browser frees the port a few
 * seconds later, and nothing tells this page. So while the only hub is
 * busy, the search runs again every few seconds, and the hub moves over by
 * itself.
 */


// The chooser shows boards with these USB vendor ids: Espressif's own
// (built-in ports on S3, C3, C6), and the USB-to-serial chips on original
// ESP32 boards: Silicon Labs, WCH and FTDI.
const FILTERS = Object.freeze([
  { usbVendorId: 0x303A },
  { usbVendorId: 0x10C4 },
  { usbVendorId: 0x1A86 },
  { usbVendorId: 0x0403 },
]);

// How often to look again while the hub is busy elsewhere, or silent.
const RETRY_MS = 3000;

const MESSAGES = Object.freeze({
  'busy': 'The hub is open in another tab or program',
  'none': 'No hub is connected yet: connect() picks one',
  'not-a-hub': 'That board did not answer like a Scene Machine hub',
  'lost': 'The hub was unplugged, or stopped working',
  'cancelled': 'No port was chosen',
  'no-usb': 'This browser cannot use USB serial ports: ' +
    'try Chrome or Edge on a computer',
  'no-answer': 'The hub stopped answering. Is another program, like a ' +
    'serial monitor, reading its port?',
});


/**
 * Which USB API this browser offers for reaching a hub. Only WebSerial for
 * now; WebUSB comes in milestone 13 (ROADMAP.md).
 *
 * @param {object} [navigator] globalThis.navigator
 * @returns {'webserial'|null}
 */
function choose (navigator) {
  return navigator && 'serial' in navigator ? 'webserial' : null;
}


/**
 * An Error for a problem code, as connect() rejects with.
 *
 * @param {string} code
 * @returns {Error} with code
 */
function problemError (code) {
  const error = new Error(MESSAGES[code] ?? code);
  error.code = code;
  return error;
}

class UsbLink {
  #serial;
  #hub;
  #clock;
  #onChange;
  #link = null;
  #problem = 'none';
  #wanted = true;         // false after disconnect(), until connect()
  #searching = null;      // the search in progress, if any
  #retryTimer = null;

  /**
   * @param {object} options
   * @param {object|null} options.serial navigator.serial, or null
   * @param {object} options.hub the Hub (js/internal/Hub.mjs)
   * @param {object} options.clock the SDK's clock
   * @param {function(): void} options.onChange connected or problem changed
   */
  constructor ({ serial, hub, clock, onChange }) {
    this.#serial = serial ?? null;
    this.#hub = hub;
    this.#clock = clock;
    this.#onChange = onChange;
    if (!this.#serial) this.#problem = 'no-usb';
  }

  // Whether a hub is connected and answering.
  get connected () {
    return this.#hub.connected;
  }

  // Why there's no hub, or null while one is connected.
  get problem () {
    return this.connected ? null : this.#problem;
  }

  // Starts watching for hubs, and looks for one now. Once that first look
  // is done, onChange is called whatever it found, so a page always hears
  // where things stand.
  start () {
    if (!this.#serial) {
      this.#onChange();
      return;
    }
    this.#serial.addEventListener('connect', () => {
      if (this.#wanted && !this.connected) this.#search();
    });
    this.#serial.addEventListener('disconnect', event => {
      if (event.target === this.#link?.port) this.#lost(this.#link);
    });
    this.#search().then(() => this.#onChange());
  }

  /**
   * Shows the browser's chooser and connects to the board picked. Must be
   * called from a click: the chooser is the first thing it does, because
   * browsers only allow it straight after one.
   *
   * @throws {Error} with code: cancelled, busy, not-a-hub, lost or no-usb
   */
  async connect () {
    if (!this.#serial) throw problemError('no-usb');
    let port;
    try {
      port = await this.#serial.requestPort({ filters: FILTERS });
    } catch (error) {
      if (error?.name === 'NotFoundError') throw problemError('cancelled');
      throw error;
    }
    this.#wanted = true;
    await this.#searching;
    if (this.connected && this.#link?.port === port) return;
    if (this.connected) await this.#drop(null);
    const result = await this.#tryPort(port);
    if (result === 'ok') return;
    const code = result === 'dead' ? 'lost' : result;
    this.#setProblem(code);
    if (code === 'busy') this.#retryLater();
    throw problemError(code);
  }

  // Closes the hub, and stops looking for it until the next connect().
  async disconnect () {
    this.#wanted = false;
    this.#clock.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    await this.#searching;
    await this.#drop('none');
  }

  /**
   * The Hub saw a sign of trouble (its onTrouble): drop the link, and look
   * again shortly.
   *
   * @param {string} code
   */
  async trouble (code) {
    await this.#drop(code);
    this.#retryLater();
  }

  /**
   * Looks through the permitted ports for a hub. Only one search runs at a
   * time; asking again while one runs gets the same one.
   *
   * @returns {Promise<void>}
   */
  #search () {
    if (this.#searching) return this.#searching;
    this.#searching = (async () => {
      try {
        if (!this.#wanted || this.connected) return;
        const ports = await this.#serial.getPorts();
        let busy = false;
        for (const port of ports) {
          const result = await this.#tryPort(port);
          if (result === 'ok' || !this.#wanted) return;
          if (result === 'busy') busy = true;
        }
        if (busy) {
          this.#setProblem('busy');
          this.#retryLater();
        } else if (this.#problem !== 'lost') {
          this.#setProblem('none');
        }
      } finally {
        this.#searching = null;
      }
    })();
    return this.#searching;
  }

  /**
   * Opens one port and asks whether it's a hub.
   *
   * @param {object} port
   * @returns {Promise<'ok'|'busy'|'dead'|'not-a-hub'>}
   */
  async #tryPort (port) {
    if (port.connected === false) return 'dead';
    const link = new SerialLink(port, {
      onLine: line => {
        if (this.#link === link) this.#hub.handleLine(line);
      },
      onLost: () => this.#lost(link),
    });
    try {
      await link.open();
    } catch {
      // The same error means "open elsewhere" and "unplugged since": a port
      // that's no longer connected is the second (docs/HUB.md).
      return port.connected === false ? 'dead' : 'busy';
    }
    this.#link = link;
    try {
      await this.#hub.attach(link);
    } catch {
      if (this.#link === link) this.#link = null;
      await link.close();
      return 'not-a-hub';
    }
    this.#clock.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#problem = null;
    this.#onChange();
    return 'ok';
  }

  // The link stopped working: the hub was unplugged, or crashed.
  #lost (link) {
    if (link !== this.#link) return;
    this.#drop('lost');
  }

  /**
   * Lets go of the current link.
   *
   * @param {string|null} problem the reason to report, or null for none
   */
  async #drop (problem) {
    const link = this.#link;
    this.#link = null;
    const was = this.connected;
    this.#hub.detach();
    if (problem) this.#problem = problem;
    if (was || problem) this.#onChange();
    await link?.close();
  }

  // Records a problem, telling the page if it's new.
  #setProblem (code) {
    if (this.#problem === code) return;
    this.#problem = code;
    this.#onChange();
  }

  // Searches again in a few seconds, unless one is already arranged.
  #retryLater () {
    if (this.#retryTimer !== null) return;
    this.#retryTimer = this.#clock.setTimeout(() => {
      this.#retryTimer = null;
      this.#search();
    }, RETRY_MS);
  }
}

/**
 * clock.mjs: the real clock, the SDK's one way to tell the time and wait.
 *
 * Why not just call setTimeout() like everyone else? Because of testing.
 * Much of what the SDK does is about time: re-send every state once a
 * second, give up on a silent device after two seconds, wait 400 ms between
 * the steps of an animation. A test that used real timers would have to sit
 * and wait through all of that, and would sometimes fail just because the
 * computer was busy. So the SDK never touches the browser's timers itself:
 * it asks a "clock" object, and whoever creates the SDK decides which clock
 * that is. A real page gets this real one; a test gets a pretend one it
 * controls completely. It's a common trick, often called injecting a clock.
 *
 * Everything in the SDK that waits (the refresh loop, timeouts, sm.sleep())
 * asks a clock instead of calling setTimeout directly. In a page that's this
 * one, the browser's own timers. Tests hand the SDK a fake clock instead
 * (js/tests/fakes/FakeClock.mjs) that they can move forward by hand, so a
 * test of "ten seconds later" runs instantly.
 *
 * A clock has four things:
 * - now(): the time in milliseconds, like Date.now()
 * - setTimeout(fn, ms) and clearTimeout(id): run fn once, later
 * - sleep(ms): a promise that settles after ms
 */

const realClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: id => globalThis.clearTimeout(id),
  sleep: ms => new Promise(resolve => globalThis.setTimeout(resolve, ms)),
});

/**
 * firmware.mjs: the manifest, and the images it lists (js/README.md,
 * "Firmware updates").
 *
 * A few words:
 * - Manifest: a small JSON file listing the newest image for each
 *   firmware name and board, beside the images themselves. Ours is at
 *   scenemachine.org/firmware/manifest.json; a maker can host their own.
 * - Image entry: { name, board, version, url, size, sha256, signature },
 *   as arduino/tools/sign_image.py prints it. url is relative to the
 *   manifest. sha256 and signature are URL-safe base64.
 *
 * Why does the page check the image's SHA-256 when the device does too?
 * The device would only find out at the very end, after a minute of
 * sending; a download that came back wrong (a proxy, a captive portal's
 * page) is better caught before it starts. The signature is only the
 * device's to check: a page that's been tampered with could say anything.
 */

// Ours, used unless the page names another.
const DEFAULT_MANIFEST =
  'https://scenemachine.org/firmware/manifest.json';

/**
 * Compares two versions, like "0.2.10" and "0.3", number by number, as the
 * device does (sceneMachineCompareVersions()).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} less than 0, 0 or more than 0
 */
function compareVersions (a, b) {
  const split = v => String(v).split(/(\d+)/).filter(s => s !== '');
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const numbers = /^\d+$/.test(x[i]) && /^\d+$/.test(y[i]);
    const d = numbers ? Number(x[i]) - Number(y[i])
      : (x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Reads a manifest.
 *
 * @param {string} url
 * @param {function} fetchFn fetch, or a test's stand-in
 * @returns {Promise<{url: string, images: object[]}>}
 * @throws {Error} code 'manifest' if it can't be read
 */
async function readManifest (url, fetchFn) {
  let manifest;
  try {
    const response = await fetchFn(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    manifest = await response.json();
  } catch (cause) {
    const error = new Error(`Couldn't read the firmware list at ${url}: ` +
      cause.message);
    error.code = 'manifest';
    throw error;
  }
  if (!Array.isArray(manifest?.images)) {
    const error = new Error(`${url} has no images list`);
    error.code = 'manifest';
    throw error;
  }
  return { url, images: manifest.images.filter(isEntry) };
}

/**
 * The newest image for a firmware name and board, or null.
 *
 * @param {{images: object[]}} manifest
 * @param {string} name
 * @param {string} board
 * @returns {object|null}
 */
function newestImage (manifest, name, board) {
  let best = null;
  for (const image of manifest.images) {
    if (image.name !== name || image.board !== board) continue;
    if (!best || compareVersions(image.version, best.version) > 0) {
      best = image;
    }
  }
  return best;
}

/**
 * Downloads an image, and checks its size and SHA-256 against its entry.
 *
 * @param {{url: string}} manifest
 * @param {object} entry
 * @param {function} fetchFn
 * @returns {Promise<Uint8Array>}
 * @throws {Error} code 'download' or 'corrupt'
 */
async function downloadImage (manifest, entry, fetchFn) {
  const url = new URL(entry.url, manifest.url).href;
  let bytes;
  try {
    const response = await fetchFn(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (cause) {
    const error = new Error(`Couldn't download ${url}: ${cause.message}`);
    error.code = 'download';
    throw error;
  }
  const sha = base64url(new Uint8Array(
    await globalThis.crypto.subtle.digest('SHA-256', bytes)));
  if (bytes.length !== entry.size || sha !== entry.sha256) {
    const error = new Error(`${url} isn't the image the firmware list ` +
      'describes (its size or SHA-256 is different)');
    error.code = 'corrupt';
    throw error;
  }
  return bytes;
}

/**
 * Bytes as URL-safe base64 with no padding, as messages and the hub carry
 * them.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function base64url (bytes) {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The start of an update, as the device takes it.
 *
 * @param {object} entry
 * @param {{downgrade?: boolean}} [options]
 * @returns {string}
 */
function startMessage (entry, { downgrade = false } = {}) {
  let message = `upd=${entry.name}&v=${entry.version}&board=${entry.board}` +
    `&size=${entry.size}&sha=${entry.sha256}`;
  if (downgrade) message += '&down=1';
  return message;
}

// Whether a manifest item has what an image entry needs.
function isEntry (e) {
  return e && typeof e.name === 'string' && typeof e.board === 'string' &&
    typeof e.version === 'string' && typeof e.url === 'string' &&
    Number.isInteger(e.size) && typeof e.sha256 === 'string' &&
    typeof e.signature === 'string';
}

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


// How often a confirmed message is resent while waiting for an ack.
const RESEND_MS = 250;
const DISCOVER_MS = 1500;

// How long pair(), unpair() and configure() wait for the device's answer,
// and how often they ask again meanwhile.
const SETUP_MS = 3000;
const SETUP_RESEND_MS = 500;

// A firmware update (docs/MESSAGE_FORMAT.md, "Firmware updates"): the most
// image bytes in one chunk (SM_UPDATE_CHUNK), how many chunks go before
// waiting to hear where the device is, how long to wait, and how long a
// device may say nothing at all before the update is given up.
const CHUNK = 240;
const WINDOW = 16;
const UPDATE_WAIT_MS = 1000;
const UPDATE_SILENT_MS = 10000;

// How many recent event numbers to remember per device, to drop repeats.
const EVENT_MEMORY = 16;

class SceneMachinePlugin {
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

class SceneMachine {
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
const u8 = n => n & 0xff;

// A number as C++'s int8_t would hold it: -128 to 127, wrapping.
const i8 = n => (n << 24) >> 24;


/**
 * i scaled by scale/256: scale8(i, 255) is i, and scale8(i, 0) is 0.
 *
 * @param {number} i 0 to 255
 * @param {number} scale 0 to 255
 * @returns {number}
 */
function scale8 (i, scale) {
  return (i * (1 + scale)) >> 8;
}


// Like scale8(), but never rounds a lit value down to 0.
function scale8_video (i, scale) {
  return ((i * scale) >> 8) + (i && scale ? 1 : 0);
}


// i + j, stopping at 255.
function qadd8 (i, j) {
  return Math.min(i + j, 255);
}


// i - j, stopping at 0.
function qsub8 (i, j) {
  return Math.max(i - j, 0);
}


// From a toward b: amountOfB 0 is a, and 255 is b.
function blend8 (a, b, amountOfB) {
  const partial = (((a << 8) | b) + b * amountOfB - a * amountOfB) & 0xffff;
  return partial >> 8;
}


// A sine wave: 0 to 255 for the angle, and 0 to 255 out, 128 in the middle.
function sin8_C (theta) {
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
function ease8InOutQuad (i) {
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
function beatsin8 (beatsPerMinute, lowest, highest, ms, timebase = 0,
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
function inoise8 (x, y) {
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
function blend (a, b, amountOfB) {
  if (amountOfB === 0) return a;
  if (amountOfB === 255) return b;
  return {
    r: blend8(a.r, b.r, amountOfB),
    g: blend8(a.g, b.g, amountOfB),
    b: blend8(a.b, b.b, amountOfB),
  };
}


// A color dimmed toward black: 0 leaves it, and 255 is black.
function fadeToBlackBy (c, amount) {
  const keep = 255 - amount;
  return { r: scale8(c.r, keep), g: scale8(c.g, keep), b: scale8(c.b, keep) };
}


// A color scaled by scale/256, each lit channel staying lit.
function scaleVideo (c, scale) {
  return {
    r: scale8_video(c.r, scale),
    g: scale8_video(c.g, scale),
    b: scale8_video(c.b, scale),
  };
}


// Two colors added, each channel stopping at 255.
function add (a, b) {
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
function hash32 (x) {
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
function random3 (a, b, c) {
  return hash32((a + hash32((b + hash32((c + 0x9e3779b9) >>> 0)) >>> 0)) >>>
    0);
}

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
const MAX_COLORS$1 = 8;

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

const BLACK = Object.freeze({ r: 0, g: 0, b: 0 });
const WHITE = Object.freeze({ r: 255, g: 255, b: 255 });


/**
 * A number from a message in thousandths: "0.25" is 250, exactly.
 *
 * @param {string|undefined} text
 * @returns {number|null} null if it isn't a number
 */
function readThousandths (text) {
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
function readLevel (values, key, max, fallback) {
  let n = readThousandths(values.get(key));
  if (n === null) return fallback;
  n = Math.min(Math.max(n, 0), 1000);
  return Math.floor((n * max + 500) / 1000);
}


// A level in thousandths, held from low to high; or fallback.
function readMilli (values, key, low, high, fallback) {
  const n = readThousandths(values.get(key));
  if (n === null) return fallback;
  return Math.min(Math.max(n, low), high);
}


// A list's items, at most MAX_COLORS of them.
function readList (values, key) {
  const text = values.get(key);
  if (text === undefined) return [];
  return text.split(',').slice(0, MAX_COLORS$1);
}


/**
 * A color from a message: `rrggbb`, or a white like `2700k`.
 *
 * @param {string|undefined} text
 * @returns {{r: number, g: number, b: number}|null} null if neither
 */
function readColor (text) {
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
function kelvinToRgb (kelvin) {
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
function readColorKey (values, key, fallback) {
  return readColor(values.get(key)) ?? fallback;
}


// The state's `colors` list; an item that isn't a color is black.
function readColors (values) {
  return readList(values, 'colors').map(item => readColor(item) ?? BLACK);
}

/**
 * off.mjs: every pixel dark, the twin of arduino/src/effects/off.cpp. A
 * state with no `effect` is off too.
 */



function readOff () {}


function drawOff () {
  return BLACK;
}


const off = { name: 'off', read: readOff, draw: drawOff };

/**
 * solid.mjs: every pixel one color, the twin of
 * arduino/src/effects/solid.cpp.
 */



function readSolid (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
}


function drawSolid (e) {
  return e.color;
}


const solid = { name: 'solid', read: readSolid, draw: drawSolid };

/**
 * stripes.mjs: bands of color along the strip, the twin of
 * arduino/src/effects/stripes.cpp.
 */



/**
 * A position on a strip, as written: a pixel (`30`), or a percentage
 * (`12.5%`) in thousandths of a percent. Anything else is pixel 0.
 *
 * @returns {{value: number, percent: boolean}}
 */
function readPosition (text) {
  const percent = text.endsWith('%');
  const t = percent ? text.slice(0, -1) : text;
  let i = 0;
  let whole = 0;
  let part = 0;
  let digits = 0;
  const isDigit = ch => ch >= '0' && ch <= '9';
  while (i < t.length && isDigit(t[i])) {
    whole = Math.min(whole * 10 + Number(t[i++]), 100000);
  }
  if (i < t.length && t[i] === '.') {
    i++;
    while (i < t.length && isDigit(t[i])) {
      if (digits < 3) part = part * 10 + Number(t[i]);
      digits++;
      i++;
    }
  }
  if (i !== t.length || t.length === 0) return { value: 0, percent };
  while (digits++ < 3) part *= 10;
  if (!percent) return { value: whole, percent };
  return { value: Math.min(whole * 1000 + part, 100000), percent };
}


function readStripes (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
  e.colors = readColors(values);
  e.starts = readList(values, 'starts').map(readPosition);
  e.soften = readLevel(values, 'blend', 255, 0);
  e.scroll = readMilli(values, 'scroll', -1000, 1000, 0);
}


/**
 * The bands on a strip this long, sorted, in 256ths of a pixel: a pixel
 * takes the band its middle is in. A band starting where a later one does
 * is dropped.
 */
function stripeBands (e, count, wrap, evenly) {
  let n = e.colors.length || 1;
  const given = e.starts.length > 0 && !evenly;
  if (given && e.starts.length < n) n = e.starts.length;
  const length = count * 256;
  const bands = [];
  for (let i = 0; i < n; i++) {
    let start;
    if (!given) {
      start = Math.floor(i * length / n);
    } else if (e.starts[i].percent) {
      start = Math.floor(e.starts[i].value * length / 100000);
    } else {
      start = e.starts[i].value >= count ? length : e.starts[i].value * 256;
    }
    if (wrap && start >= length) start = 0;
    bands.push({ start, color: e.colors.length ? e.colors[i] : e.color });
  }
  bands.sort((a, b) => a.start - b.start);   // stable: equal ones keep order
  const kept = [];
  for (const band of bands) {
    if (kept.length && kept.at(-1).start === band.start) {
      kept[kept.length - 1] = band;
    } else {
      kept.push(band);
    }
  }
  while (!wrap && kept.length > 1 && kept.at(-1).start >= length) kept.pop();
  return kept;
}


// How far a scrolling pattern has moved, in 256ths of a pixel.
function scrollOffset (ms, scroll, length) {
  const moved = (ms * Math.abs(scroll) * 2) % 1000000;
  return Math.floor(moved * length / 1000000);
}


// One pixel of stripes (stripes.cpp says how blend works).
function drawStripes (e, ms, pixel, count) {
  const wrap = e.scroll !== 0;
  let evenly = false;
  if (count === 1) {
    if (!wrap) return e.colors.length ? e.colors[0] : e.color;
    count = e.colors.length || 1;
    pixel = 0;
    evenly = true;
  }
  const bands = stripeBands(e, count, wrap, evenly);
  const n = bands.length;
  const length = count * 256;

  let x = pixel * 256 + 128;
  if (wrap) {
    const moved = scrollOffset(ms, e.scroll, length);
    x = e.scroll > 0 ? (x + length - moved) % length : (x + moved) % length;
  }

  if (e.soften === 0 || n === 1) {
    let i = 0;
    while (i + 1 < n && bands[i + 1].start <= x) i++;
    if (wrap && x < bands[0].start) i = n - 1;
    return bands[i].color;
  }

  const anchors = bands.map((band, i) => {
    const lo = i === 0 && !wrap ? 0 : band.start;
    let hi;
    if (i + 1 < n) {
      hi = bands[i + 1].start;
    } else {
      hi = wrap ? length + bands[0].start : length;
    }
    return Math.floor((lo + hi) / 2);
  });
  if (!wrap) {
    const first = anchors[0];
    const span = anchors[n - 1] - first;
    for (let i = 0; i < n; i++) {
      anchors[i] = 128 + Math.floor((anchors[i] - first) * (length - 256) /
        span);
    }
    if (x <= anchors[0]) return bands[0].color;
    if (x >= anchors[n - 1]) return bands[n - 1].color;
  } else if (x < anchors[0]) {
    x += length;
  }

  let k = 0;
  while (k + 1 < n && anchors[k + 1] <= x) k++;
  const next = (k + 1) % n;
  const from = anchors[k];
  const to = k + 1 < n ? anchors[k + 1] : anchors[0] + length;
  const edge = k + 1 < n ? bands[k + 1].start : bands[0].start + length;
  const span = to - from;
  const into = x - from;
  const edgeAt = Math.min(Math.max(edge - from, 0), span);
  let amount = Math.trunc((edgeAt * e.soften + (into - edgeAt) * 255) * 255 /
    (span * e.soften));
  amount = Math.min(Math.max(amount, 0), 255);
  return blend(bands[k].color, bands[next].color, amount);
}


const stripes = {
  name: 'stripes', read: readStripes, draw: drawStripes,
};

/**
 * throb.mjs: the whole strip dimming and brightening, the twin of
 * arduino/src/effects/throb.cpp.
 */


// The old firmware's bytes for each 0-to-1 level, and its defaults.
const THROB_SPEED_MAX = 64;
const THROB_SPEED = 7;
const THROB_DEPTH = 80;


function readThrob (values, e) {
  e.color = readColorKey(values, 'color', { r: 255, g: 69, b: 0 });
  e.accent = readColorKey(values, 'accent', BLACK);
  e.speed = readLevel(values, 'speed', THROB_SPEED_MAX, THROB_SPEED);
  e.depth = readLevel(values, 'depth', 255, THROB_DEPTH);
}


function drawThrob (e, ms) {
  const dip = beatsin8(e.speed, 0, e.depth, ms, 0, Math.floor(ms / 10) & 0xff);
  return blend(fadeToBlackBy(e.color, dip), e.accent, 40);
}


const throb = { name: 'throb', read: readThrob, draw: drawThrob };

/**
 * flame.mjs: a flickering fire, the twin of arduino/src/effects/flame.cpp.
 */


// The old firmware's bytes for each 0-to-1 level, and its defaults.
const FLAME_SPEED_MAX = 30;
const FLAME_SPEED = 3;
const FLAME_SCALE_MAX = 40;
const FLAME_SCALE = 10;
const FLAME_INTENSITY = 220;


function readFlame (values, e) {
  e.color = readColorKey(values, 'color', { r: 255, g: 120, b: 20 });
  e.accent = readColorKey(values, 'accent', { r: 10, g: 0, b: 0 });
  e.speed = readLevel(values, 'speed', FLAME_SPEED_MAX, FLAME_SPEED);
  e.scale = readLevel(values, 'scale', FLAME_SCALE_MAX, FLAME_SCALE);
  e.intensity = readLevel(values, 'intensity', 255, FLAME_INTENSITY);
}


// The flame's heat, 0 to 255, as a color from accent (cool) to color (hot).
function heatToColor (e, heat) {
  let ramp = qsub8(heat, 10);
  ramp = scale8_video(ramp, ramp);
  const c = blend(e.accent, e.color, ramp);
  return heat > 200 ? blend(c, WHITE, 40) : c;
}


function drawFlame (e, ms, pixel) {
  // Time is the noise's second dimension, so the pattern rolls on.
  const t = Math.floor((Math.imul(ms, e.speed) >>> 0) / 10) & 0xffff;
  const n = inoise8((pixel * e.scale) & 0xffff, t);
  return heatToColor(e, scale8_video(n, e.intensity));
}


const flame = { name: 'flame', read: readFlame, draw: drawFlame };

/**
 * lightning.mjs: bursts of flashes along random runs of the strip, the twin
 * of arduino/src/effects/lightning.cpp.
 */


const LIGHTNING_ON = 30;
const LIGHTNING_OFF = 30;
const LIGHTNING_GROWS = 10;


function readLightning (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
  e.accent = readColorKey(values, 'accent', BLACK);
  e.colors = readColors(values);
  e.rate = readMilli(values, 'rate', 0, 1000, 1000);
  e.burst = Math.floor(readMilli(values, 'burst', 0, 30000, 0) / 1000);
}


// One pixel of lightning (lightning.cpp says how it works).
function drawLightning (e, ms, pixel, count) {
  const slotMs = 1500 + Math.floor((1000 - e.rate) * 27 / 2);
  const slot = Math.floor(ms / slotMs);
  const at = ms % slotMs;
  const flashes = e.burst || 6 + random3(slot, 0, 1) % 13;

  let length = 0;
  let grown = 0;
  for (let k = 0; k < flashes; k++) {
    length += LIGHTNING_ON + grown + LIGHTNING_OFF;
    grown += random3(slot, k, 2) % (LIGHTNING_GROWS + 1);
  }
  let begins = 0;
  if (slot > 0 && length < slotMs) {
    begins = random3(slot, 0, 3) % (slotMs - length + 1);
  }
  if (at < begins) return e.accent;

  let t = at - begins;
  grown = 0;
  for (let k = 0; k < flashes; k++) {
    const on = LIGHTNING_ON + grown;
    if (t < on) {
      const a = random3(slot, k, 4);
      const b = random3(slot, k, 5);
      const first = a % count;
      const run = 1 + b % (count - first);
      if (pixel < first || pixel >= first + run) return e.accent;
      let flash = e.color;
      if (e.colors.length) flash = e.colors[(b >>> 16) % e.colors.length];
      return scaleVideo(flash, (a >>> 16) & 1 ? 127 : 255);
    }
    t -= on;
    if (t < LIGHTNING_OFF) return e.accent;
    t -= LIGHTNING_OFF;
    grown += random3(slot, k, 2) % (LIGHTNING_GROWS + 1);
  }
  return e.accent;
}


const lightning = {
  name: 'lightning', read: readLightning, draw: drawLightning,
};

/**
 * strobe.mjs: the whole strip flashing between `color` and `accent`, the
 * twin of arduino/src/effects/strobe.cpp. A good one to copy when adding
 * an effect.
 */


const STROBE_RATE = 250;
const STROBE_DUTY = 100;


function readStrobe (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
  e.accent = readColorKey(values, 'accent', BLACK);
  e.rate = readMilli(values, 'rate', 0, 1000, STROBE_RATE);
  e.duty = readMilli(values, 'duty', 0, 1000, STROBE_DUTY);
}


// One pixel of strobe: rate × 10 flashes a second, lit for duty of each.
function drawStrobe (e, ms) {
  if (e.rate === 0) return e.accent;
  const beat = Math.floor(100000 / e.rate);
  return (ms % beat) * 1000 < beat * e.duty ? e.color : e.accent;
}


const strobe = { name: 'strobe', read: readStrobe, draw: drawStrobe };

/**
 * sparkle.mjs: soft twinkles, and now and then a comet, the twin of
 * arduino/src/effects/sparkle.cpp.
 */


const SPARKLE_DENSITY = 26;
const SPARKLE_COMETS = 128;
const SPARKLE_SLOT = 1200;
const COMET_SLOT = 4000;
const COMET_LIFE = 1500;
const COMET_STEP = 140;
const COMET_TAIL = 10;


function readSparkle (values, e) {
  e.color = readColorKey(values, 'color', { r: 255, g: 220, b: 180 });
  e.accent = readColorKey(values, 'accent', { r: 4, g: 1, b: 8 });
  e.density = readLevel(values, 'density', 255, SPARKLE_DENSITY);
  e.comets = readLevel(values, 'comets', 255, SPARKLE_COMETS);
}


// A level fading at the old firmware's pace.
function fadeFrom (peak, ms) {
  const lost = Math.floor(ms * 12 / 100);
  return lost >= peak ? 0 : peak - lost;
}


// How bright this pixel's sparkle is now, 0 if none.
function sparkleLevel (e, ms, pixel) {
  const shifted = (ms + random3(pixel, 0, 6) % SPARKLE_SLOT) >>> 0;
  const slot = Math.floor(shifted / SPARKLE_SLOT);
  const at = shifted % SPARKLE_SLOT;
  let level = 0;
  for (let back = 0; back <= 1 && back <= slot; back++) {
    const r = random3(pixel, slot - back, 7);
    if ((r & 0xff) >= e.density) continue;
    const when = (r >>> 8) % SPARKLE_SLOT;
    if (back === 0 && at < when) continue;
    const age = at + back * SPARKLE_SLOT - when;
    if (age > ms) continue;
    level = Math.max(level, fadeFrom(120 + (r >>> 24) % 40, age));
  }
  return level;
}


// One pixel of sparkle: twinkles, and now and then a comet.
function drawSparkle (e, ms, pixel, count) {
  let c = e.accent;
  const level = sparkleLevel(e, ms, pixel);
  if (level > 0) {
    let s = scaleVideo(blend(e.color, e.accent, 60), level);
    const n = inoise8((pixel * 25) & 0xffff, Math.floor(ms / 18) & 0xffff);
    s = scaleVideo(s, 255 - scale8_video(255 - n, 60));
    c = add(c, s);
  }

  const slot = Math.floor(ms / COMET_SLOT);
  const at = ms % COMET_SLOT;
  const r = random3(slot, 0, 8);
  const when = (r >>> 8) % (COMET_SLOT - COMET_LIFE);
  if ((r & 0xff) < e.comets && at >= when && at - when < COMET_LIFE) {
    const age = at - when;
    const where = random3(slot, 1, 8);
    const steps = Math.floor(age / COMET_STEP);
    let head = 0;
    if (count > 1) {
      const loop = 2 * (count - 1);
      const start = where % count;
      const walked = where >>> 31 ? start + steps
        : start + loop - steps % loop;
      head = walked % loop;
      if (head >= count) head = loop - head;
    }
    const distance = Math.abs(pixel - head);
    if (distance < COMET_TAIL) {
      const bright = scale8_video(fadeFrom(180, age),
        255 - Math.floor(255 / COMET_TAIL) * distance);
      c = add(c, scaleVideo(blend(e.color, e.accent, 70), bright));
    }
  }
  return c;
}


const sparkle = {
  name: 'sparkle', read: readSparkle, draw: drawSparkle,
};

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


// How many layers can fade at once, as on a device.
const MAX_LAYERS = 3;

// The longest fade, in milliseconds.
const MAX_FADE_MS = 60000;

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
function readMessage (message) {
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
function readEffect (values) {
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
function drawEffect (e, ms, pixel, count) {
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
class Layers {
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
 *     name: 'candle', type: 'led', settings: { pixels: 3 } }]);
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
 *
 * Its settings are a real strip's (SceneMachineLeds.h): pixels, reversed
 * and window, in the record's settings, and sm.updateDevice() changes them
 * the same way. It blinks for sm.identify() too. (order and power are
 * taken and kept, but change nothing on a screen.)
 */


// How long a blink lasts, and each flash of it, as on a real strip.
const BLINK_MS = 3000;
const BLINK_FLASH_MS = 250;

// How the screen shows an LED's level: LEDs look brighter to the eye than
// the same number on a screen, so draw() lifts the dim end to match.
const GAMMA = 2.2;

// The narrowest pixel, in screen pixels, before a strip wraps into rows.
const MIN_CELL = 4;

class SimulatedLedsPlugin {
  static id = 'simulated-leds';
  static refresh = false;
  static needsHub = false;

  #now;
  #strips = new Map();   // device id -> its Layers
  #blinks = new Map();   // device id -> when its blink ends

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

  /**
   * Makes a strip blink white for a few seconds.
   *
   * @param {null} hub unused
   * @param {object} device
   */
  async identify (hub, device) {
    this.#blinks.set(device.id, this.time() + BLINK_MS);
  }

  /**
   * Changes a strip's name, tags or settings. A simulated strip keeps
   * nothing itself: its record is everything there is, so keep changes
   * nothing.
   *
   * @param {null} hub unused
   * @param {object} device
   * @param {object} changes { name, tags, ...settings }
   * @param {{clear?: string[]}} options
   * @returns {Promise<object>} the strip as it now is, paired here
   */
  async configure (hub, device, changes, { clear = [] } = {}) {
    const { name = device.name, tags = device.tags, ...settings } = changes;
    return {
      ...device,
      name,
      tags: clear.includes('tags') ? [] : [tags].flat(),
      settings: { ...device.settings, ...settings },
      paired: 'here',
    };
  }

  /**
   * Takes a strip out of the room.
   *
   * @param {null} hub unused
   * @param {object} device
   * @returns {Promise<object>}
   */
  async unpair (hub, device) {
    this.#strips.delete(device.id);
    return { ...device, paired: 'none' };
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
    const { reversed, start, total } = placing(device, count);
    const blinkEnds = this.#blinks.get(device.id);
    const blinking = blinkEnds !== undefined && ms < blinkEnds;
    const lit = blinking && Math.floor(ms / BLINK_FLASH_MS) % 2 === 0;
    for (let i = 0; i < count; i++) {
      if (blinking) {
        const level = lit ? 255 : 0;
        out.push({ r: level, g: level, b: level });
        continue;
      }
      const place = start + (reversed ? count - 1 - i : i);
      out.push(layers.draw(ms, place, total));
    }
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


// How many pixels a device record says it has: settings.pixels, or 1.
function pixelCount (device) {
  const n = device.settings?.pixels;
  return Number.isInteger(n) && n > 0 ? n : 1;
}


/**
 * Where a strip's pixels are, to the effects, as SceneMachineLeds works it
 * out: counted from the other end if reversed, and from the window's start
 * in a longer strip.
 *
 * @returns {{reversed: boolean, start: number, total: number}}
 */
function placing (device, count) {
  const { reversed, window } = device.settings ?? {};
  const [start, total] = Array.isArray(window) ? window : [0, 0];
  const windowed = Number.isInteger(start) && Number.isInteger(total) &&
    start >= 0 && total > 0 && start < total;
  return {
    reversed: reversed === true || reversed === 1,
    start: windowed ? start : 0,
    total: windowed ? total : count,
  };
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

/**
 * lighteffects.mjs: what each LED effect takes, as data a page can build a
 * form from (docs/EFFECTS.md has the same, in words).
 *
 * Why describe the effects here, rather than let each page list them? The
 * SDK already knows every effect's keys and defaults: they're how a device
 * reads a state. A page that offers effects (an effect editor, a test page)
 * would otherwise copy those keys, ranges and defaults, and drift from them
 * the day an effect changes. Here they're held to the simulator by a test
 * (tests/effects.test.mjs): a default given in full draws exactly what
 * leaving the key out draws.
 *
 * Each effect is { name, label, keys }. Each key is
 * { key, kind, label, default?, ... } and the kinds are:
 * - 'color': one color, '#rrggbb' or a white like '2700K'.
 * - 'colors': a list of colors, up to `max`.
 * - 'number': from `min` to `max` in steps of `step`; `unit` if it has one.
 *   `warnAbove`, when present, is where it gets unsafe for some people
 *   (strobe's rate: see docs/EFFECTS.md "strobe").
 * - 'positions': points along a strip, up to `max`, as '40%' or a pixel
 *   number (docs/MESSAGE_FORMAT.md "Positions on a strip").
 * A key with no `default` is the device's own choice (lightning's burst is
 * random). Labels are plain English defaults; a page may show its own.
 *
 * LIGHT_KEYS are the keys every effect takes (brightness, fade), listed once.
 *
 * @example
 * import { LIGHT_EFFECTS } from './js/index.mjs';
 * const flame = LIGHT_EFFECTS.find(e => e.name === 'flame');
 * flame.keys.map(k => k.label);   // ['Hot color', 'Cool color', 'Speed', ...]
 */

const MAX_COLORS = 8;

/** A 0-to-1 level. Steps are thousandths, as a message carries them. */
const level = (key, label, value) =>
  ({ key, kind: 'number', label, min: 0, max: 1, step: 0.001, default: value });

const color = (key, label, value) => ({ key, kind: 'color', label, default: value });

/** The keys every effect takes. */
const LIGHT_KEYS = deepFreeze([
  level('brightness', 'Brightness', 1),
  { key: 'fade', kind: 'number', label: 'Fade', min: 0, max: 60000, step: 100, unit: 'ms', default: 0 },
]);

/** Every effect, in the order a menu would show them, `off` last. */
const LIGHT_EFFECTS = deepFreeze([
  { name: 'solid', label: 'Solid', keys: [
    color('color', 'Color', '#ffffff'),
  ] },
  { name: 'stripes', label: 'Stripes', keys: [
    { key: 'colors', kind: 'colors', label: 'Colors', max: MAX_COLORS, default: ['#ffffff'] },
    { key: 'starts', kind: 'positions', label: 'Band starts', max: MAX_COLORS },
    level('blend', 'Blend', 0),
    { key: 'scroll', kind: 'number', label: 'Scroll', min: -1, max: 1, step: 0.001, default: 0 },
  ] },
  { name: 'throb', label: 'Throb', keys: [
    color('color', 'Color', '#ff4500'),
    color('accent', 'Accent', '#000000'),
    level('speed', 'Speed', 0.11),
    level('depth', 'Depth', 0.314),
  ] },
  { name: 'flame', label: 'Flame', keys: [
    color('color', 'Hot color', '#ff7814'),
    color('accent', 'Cool color', '#0a0000'),
    level('speed', 'Speed', 0.1),
    level('scale', 'Flame size', 0.25),
    level('intensity', 'Heat', 0.862),
  ] },
  { name: 'lightning', label: 'Lightning', keys: [
    { key: 'colors', kind: 'colors', label: 'Colors', max: MAX_COLORS, default: ['#ffffff'] },
    color('accent', 'Background', '#000000'),
    level('rate', 'How often', 1),
    { key: 'burst', kind: 'number', label: 'Flashes per burst', min: 1, max: 30, step: 1 },
  ] },
  { name: 'strobe', label: 'Strobe', keys: [
    color('color', 'Color', '#ffffff'),
    color('accent', 'Background', '#000000'),
    { ...level('rate', 'Rate', 0.25), warnAbove: 0.3 },
    level('duty', 'Flash length', 0.1),
  ] },
  { name: 'sparkle', label: 'Sparkle', keys: [
    color('color', 'Sparkle color', '#ffdcb4'),
    color('accent', 'Sky color', '#040108'),
    level('density', 'Density', 0.1),
    level('comets', 'Comets', 0.5),
  ] },
  { name: 'off', label: 'Off', keys: [] },
]);

/** Freezes a value and everything in it, so no page can change the list. */
function deepFreeze (value) {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * version.mjs: which release of the SDK this is.
 *
 * One version covers the whole SDK, the JavaScript and the Arduino library
 * alike. It lives in arduino/library.properties (where the Arduino IDE
 * wants it), and js/build.sh copies it here, so a page can ask which SDK
 * it has: `import { VERSION } from './js/index.mjs'`.
 *
 * Why a file the build writes, instead of reading library.properties? A
 * browser can't read that file from a page on another site, and the source
 * has to run as committed, with no build step. So the number is written
 * down twice, and `sh js/build.sh --check` fails if the two disagree.
 */

const VERSION = '0.4.1';

export { LIGHT_EFFECTS, LIGHT_KEYS, SceneMachine, SceneMachinePlugin, SimulatedLedsPlugin, VERSION, kelvinToRgb };
