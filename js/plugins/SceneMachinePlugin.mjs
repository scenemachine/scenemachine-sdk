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
 *
 * Messages are built and read by js/internal/message.mjs
 * (docs/MESSAGE_FORMAT.md).
 */

import { toMessage, fromMessage, encodeMessage } from '../internal/message.mjs';

// How often a confirmed message is resent while waiting for an ack.
export const RESEND_MS = 250;

// How many recent event numbers to remember per device, to drop repeats.
const EVENT_MEMORY = 16;

export class SceneMachinePlugin {
  static id = 'scenemachine';
  static refresh = true;

  #waiting = new Map();   // `${mac}|${seq}` -> resolve, for confirms
  #acked = new Set();     // acks that arrived before anyone waited
  #recentEvents = new Map();   // mac -> recent es numbers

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
    hub.espnow.on('message', ({ from, rssi, message }) => {
      if (!room.known(from)) return;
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
