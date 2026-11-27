/**
 * FakeClock.mjs: a clock for tests, which only moves when a test says so.
 *
 * The SDK asks a clock for the time and to wait (js/internal/clock.mjs).
 * With this one, nothing happens on its own: a test calls
 * await clock.advance(1000) to jump one second ahead, and every timer due by
 * then runs, in order. So "the refresh one second later" or "a timeout after
 * two seconds" are tested instantly and the same way every time.
 */

export class FakeClock {
  #now;
  #timers = [];   // { id, at, fn }, kept in order of at
  #nextId = 1;

  /**
   * @param {number} [start] the starting time, in ms since 1970
   */
  constructor (start = Date.UTC(2026, 10, 27, 12)) {
    this.#now = start;
  }

  now () {
    return this.#now;
  }

  /**
   * @param {function(): void} fn
   * @param {number} ms
   * @returns {number} an id for clearTimeout
   */
  setTimeout (fn, ms) {
    const timer = { id: this.#nextId++, at: this.#now + Math.max(0, ms), fn };
    const index = this.#timers.findIndex(t => t.at > timer.at);
    this.#timers.splice(index < 0 ? this.#timers.length : index, 0, timer);
    return timer.id;
  }

  /**
   * @param {number} id
   */
  clearTimeout (id) {
    this.#timers = this.#timers.filter(t => t.id !== id);
  }

  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  sleep (ms) {
    return new Promise(resolve => this.setTimeout(resolve, ms));
  }

  /**
   * Moves time forward, running every timer that falls due on the way, and
   * letting the promises they start settle in between.
   *
   * @param {number} ms
   */
  async advance (ms) {
    const end = this.#now + ms;
    await settle();
    while (this.#timers.length > 0 && this.#timers[0].at <= end) {
      const timer = this.#timers.shift();
      this.#now = timer.at;
      timer.fn();
      await settle();
    }
    this.#now = end;
    await settle();
  }

  // How many timers are waiting (for tests that check nothing is left).
  get pending () {
    return this.#timers.length;
  }
}


/**
 * Lets pending promise callbacks run, using a real timer turn.
 *
 * @returns {Promise<void>}
 */
function settle () {
  return new Promise(resolve => globalThis.setTimeout(resolve, 0));
}
