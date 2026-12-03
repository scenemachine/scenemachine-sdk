/**
 * FakeHub.mjs: a pretend hub for tests.
 *
 * Why a fake? The SDK's whole job is sending the right messages at the right
 * times, and that's exactly what this records. A test can check every message,
 * pretend to be a device answering, or make sending fail, instantly and with no
 * board on the desk.
 *
 * The real hub is a board on USB that sends messages to devices by radio and
 * passes their replies back (docs/HUB.md). To plugins it is a set of pipes;
 * this fake has the one milestone 2 needs, espnow:
 * - broadcast(message) and send(mac, message) are recorded in hub.sent, so
 *   a test can check exactly what went out;
 * - hub.deviceSays(mac, message) pretends a device sent a message back;
 * - hub.onSend(fn) lets a test answer as a device would (fn sees each send);
 * - hub.failing = true makes the next sends throw, to test error handling;
 * - espnow.sendChunk() passes firmware chunks to onSend as { to, chunk }.
 */

export class FakeHub {
  // Every message sent: { to: '*' | mac, message }.
  sent = [];

  // Set to true to make sends fail.
  failing = false;

  // How many chunks of firmware updates went out (not kept in sent).
  chunks = 0;

  #listeners = new Set();
  #onSend = null;

  constructor () {
    this.espnow = {
      broadcast: async message => this.#record('*', message),
      send: async (mac, message) => this.#record(mac, message),
      sendChunk: async (mac, offset, base64) => {
        if (this.failing) throw new Error('The fake hub is set to fail');
        this.chunks++;
        this.#onSend?.({ to: mac, chunk: { offset, base64 } });
        return true;
      },
      on: (event, fn) => {
        if (event === 'message') this.#listeners.add(fn);
      },
    };
  }

  /**
   * Pretends a device sent a message.
   *
   * @param {string} from the device's MAC
   * @param {string} message
   * @param {number} [rssi]
   */
  deviceSays (from, message, rssi = -60, auth = 'none') {
    for (const fn of this.#listeners) fn({ from, rssi, message, auth });
  }

  /**
   * One of the hub's own requests (Hub.command()), recorded in sent with
   * to 'hub'. `pair <MAC> <pk> [room]` is passed to onSend as the pair
   * message the real hub would send the device, with a pretend locked key.
   *
   * @param {string} text
   * @returns {Promise<object>}
   */
  async command (text) {
    if (this.failing) throw new Error('The fake hub is set to fail');
    this.sent.push({ to: 'hub', message: text });
    const pair = /^pair (\S+) (\S+)(?: (\S+))?$/.exec(text);
    if (pair) {
      const [, mac, , room] = pair;
      let message = 'pair=1&key=locked&pk=hubkey';
      if (room) message += `&room=${room}`;
      this.#onSend?.({ to: mac, message });
    }
    return { ev: 'sent', ok: true };
  }

  /**
   * Calls fn after every send, as { to, message }, so a test can reply.
   *
   * @param {function({to: string, message: string}): void} fn
   */
  onSend (fn) {
    this.#onSend = fn;
  }

  // The messages sent so far, without their addresses.
  get messages () {
    return this.sent.map(s => s.message);
  }

  /**
   * @param {string} to
   * @param {string} message
   * @returns {boolean} the radio's ack, always true here
   */
  #record (to, message) {
    if (this.failing) throw new Error('The fake hub is set to fail');
    const sent = { to, message };
    this.sent.push(sent);
    this.#onSend?.(sent);
    return true;
  }
}
