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
export const ANSWER_MS = 3000;

// How long a probe waits for a board to say it's a hub, and how often it
// asks again (opening can restart some boards, and they need a moment).
export const PROBE_MS = 2000;
export const PROBE_EVERY_MS = 500;

// After this many unanswered requests in a row, something is wrong with the
// link (docs/HUB.md: another program reading the same port, for one).
export const MISSED_LIMIT = 3;

export class Hub {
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
    if (!this.#ready) return Promise.reject(lostError());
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
        .catch(() => this.#settle(id, null, lostError()));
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
      reject(lostError());
    }
    this.#waiting.clear();
    for (const { reject } of this.#queue.splice(0)) reject(lostError());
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
function lostError () {
  const error = new Error('The hub is not connected');
  error.code = 'lost';
  return error;
}
