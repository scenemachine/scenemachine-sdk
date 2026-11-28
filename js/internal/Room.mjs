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
 */

import { Emitter } from '../Emitter.mjs';
import { Registry } from './Registry.mjs';
import { nextSeq } from './seq.mjs';
import { toMessage } from './message.mjs';

export class Room {
  #events = new Emitter();
  #registry = new Registry();
  #plugins = new Map();   // plugin id -> plugin
  #hub = null;
  #clock;
  #refreshMs;
  #timer = null;
  #lastSeq = -1;

  /**
   * @param {object} options
   * @param {object} [options.hub] the hub's pipes, if one is connected
   * @param {object} options.clock now, setTimeout, clearTimeout, sleep
   * @param {object[]} [options.plugins] plugin instances
   * @param {number} [options.refreshMs] how often to re-send; 0 turns it off
   */
  constructor ({ hub = null, clock, plugins = [], refreshMs = 1000 }) {
    if (!clock) throw new TypeError('Room needs a clock');
    this.#clock = clock;
    this.#refreshMs = refreshMs;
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
      heard: (id, rssi) => this.#heard(id, rssi),
      event: (id, event, values) => this.#deviceEvent(id, event, values),
      report: (id, values) => this.#report(id, values),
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
    if (status.connected) this.#refresh();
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
