/**
 * FakeHub.mjs: a pretend hub for tests.
 *
 * Why a fake? The SDK's whole job is sending the right lines at the right
 * times, and that's exactly what this records. A test can check every line,
 * pretend to be a device answering, or make sending fail, instantly and with no
 * board on the desk.
 *
 * The real hub is a board on USB that sends lines to devices by radio and
 * passes their replies back (docs/HUB.md). To plugins it is a set of pipes;
 * this fake has the one milestone 2 needs, espnow:
 * - broadcast(line) and send(mac, line) are recorded in hub.sent, so a test
 *   can check exactly what went out;
 * - hub.deviceSays(mac, line) pretends a device sent a line back;
 * - hub.onSend(fn) lets a test answer as a device would (fn sees each send);
 * - hub.failing = true makes the next sends throw, to test error handling.
 */

export class FakeHub {
  // Every line sent: { to: '*' | mac, line }.
  sent = [];

  // Set to true to make sends fail.
  failing = false;

  #listeners = new Set();
  #onSend = null;

  constructor () {
    this.espnow = {
      broadcast: async line => this.#record('*', line),
      send: async (mac, line) => this.#record(mac, line),
      on: (event, fn) => {
        if (event === 'line') this.#listeners.add(fn);
      },
    };
  }

  /**
   * Pretends a device sent a line.
   *
   * @param {string} from the device's MAC
   * @param {string} line
   * @param {number} [rssi]
   */
  deviceSays (from, line, rssi = -60) {
    for (const fn of this.#listeners) fn({ from, rssi, line });
  }

  /**
   * Calls fn after every send, as { to, line }, so a test can reply.
   *
   * @param {function({to: string, line: string}): void} fn
   */
  onSend (fn) {
    this.#onSend = fn;
  }

  // The lines sent so far, without their addresses.
  get lines () {
    return this.sent.map(s => s.line);
  }

  /**
   * @param {string} to
   * @param {string} line
   * @returns {boolean} the radio's ack, always true here
   */
  #record (to, line) {
    if (this.failing) throw new Error('The fake hub is set to fail');
    const sent = { to, line };
    this.sent.push(sent);
    this.#onSend?.(sent);
    return true;
  }
}
