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

import { Emitter } from '../Emitter.mjs';
import { Registry } from './Registry.mjs';
import { nextSeq } from './seq.mjs';
import { toMessage } from './message.mjs';

// The longest name, and list of tags, a device keeps.
const MAX_NAME = 32;
const MAX_TAGS = 64;

export class Room {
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
    if (!this.#hubReady()) throw lostError();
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
    if (!this.#hubReady()) throw lostError();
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
function lostError () {
  const error = new Error('The hub is not connected');
  error.code = 'lost';
  return error;
}
