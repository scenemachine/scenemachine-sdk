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

export class Registry {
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
