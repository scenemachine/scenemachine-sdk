/*! Scene Machine SDK 0.4.1 | MIT License | https://github.com/scenemachine/scenemachine-sdk */
/**
 * FakeSerial.mjs: a pretend navigator.serial, with pretend boards on it.
 *
 * WebSerial is the browser's way to reach USB serial ports. This fake
 * stands in for it in tests, so the SDK's connecting code (UsbLink,
 * SerialLink, Hub) can be put through unplugging, busy ports and boards
 * that aren't hubs, in milliseconds and with no hardware.
 *
 * Why should anyone trust a fake? Because this one copies what the real
 * thing was seen to do, error messages and all (docs/HUB.md, "What
 * WebSerial actually does", found with js/tests/manual/serial-probe.html).
 * If Chrome is ever seen doing something else, this file changes first.
 *
 * A few words:
 * - Board: something plugged into USB. makeHub() is one that speaks the
 *   hub's protocol; makeListener() answers like our Listener test sketch;
 *   makeSilent() says nothing; makeJunk() prints garbage.
 * - Port: what the page gets for a board, a FakePort. Unplugging kills it
 *   for good, like a real one; plugging the board in again makes a new one.
 * - Permitted: whether the page may use the port without asking. getPorts()
 *   returns only permitted ports; requestPort() permits the one picked.
 *
 * @example
 * const serial = new FakeSerial();
 * const hub = makeHub();
 * const port = serial.plug(hub, { permitted: true });
 * serial.unplug(port);      // reading fails: "The device has been lost."
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();


/**
 * Chrome's errors, word for word.
 *
 * @param {string} name
 * @param {string} message
 * @returns {Error}
 */
function domError (name, message) {
  if (typeof DOMException === 'function') {
    return new DOMException(message, name);
  }
  const error = new Error(message);
  error.name = name;
  return error;
}

const ERRORS = Object.freeze({
  cancelled: () => domError('NotFoundError', "Failed to execute " +
    "'requestPort' on 'Serial': No port selected by the user."),
  cantOpen: () => domError('NetworkError', "Failed to execute 'open' on " +
    "'SerialPort': Failed to open serial port."),
  lost: () => domError('NetworkError', 'The device has been lost.'),
});

class FakeSerial extends EventTarget {
  #ports = [];      // every port, plugged in and permitted or not
  #pick = null;     // what the next requestPort() returns

  /**
   * Plugs a board in, returning its new port. Fires "connect" for a
   * permitted port, as Chrome does.
   *
   * @param {object} board from makeHub() and friends
   * @param {object} [options]
   * @param {boolean} [options.permitted] the page may use it already
   * @param {number} [options.usbVendorId] default Espressif's
   * @returns {FakePort}
   */
  plug (board, { permitted = false, usbVendorId = 0x303A } = {}) {
    const port = new FakePort(board, usbVendorId);
    port.permitted = permitted;
    this.#ports.push(port);
    if (permitted) this.#fire('connect', port);
    return port;
  }

  /**
   * Unplugs a port's board: an open port's reading fails, "disconnect"
   * fires, and the port is dead for good.
   *
   * @param {FakePort} port
   * @param {object} [options]
   * @param {boolean} [options.stillListed] keep it in getPorts(), dead.
   *   Chrome leaves unplugged ports out of the list, but a port object the
   *   SDK got earlier is still dead, and other browsers may list it; the
   *   SDK must cope either way.
   */
  unplug (port, { stillListed = false } = {}) {
    port.unplugged();
    if (!stillListed) this.#ports = this.#ports.filter(p => p !== port);
    if (port.permitted) this.#fire('disconnect', port);
  }

  /**
   * Unplugs a board and plugs it back in, like a person would.
   *
   * @param {FakePort} port
   * @returns {FakePort} the new port
   */
  replug (port) {
    this.unplug(port);
    return this.plug(port.board, {
      permitted: port.permitted, usbVendorId: port.getInfo().usbVendorId,
    });
  }

  /**
   * Sets what the chooser returns next: a port, or null for "cancelled".
   *
   * @param {FakePort|null} port
   */
  willPick (port) {
    this.#pick = port;
  }

  async getPorts () {
    return this.#ports.filter(p => p.permitted);
  }

  async requestPort ({ filters = [] } = {}) {
    const port = this.#pick;
    this.#pick = null;
    const vendor = port?.getInfo().usbVendorId;
    if (!port || !filters.some(f => f.usbVendorId === vendor)) {
      throw ERRORS.cancelled();
    }
    port.permitted = true;
    return port;
  }

  #fire (type, port) {
    const event = new Event(type);
    Object.defineProperty(event, 'target', { value: port });
    this.dispatchEvent(event);
  }
}

class FakePort {
  board;
  permitted = false;
  readable = null;
  writable = null;
  connected = true;
  #vendor;
  #controller = null;
  #heldElsewhere = false;

  constructor (board, usbVendorId) {
    this.board = board;
    this.#vendor = usbVendorId;
  }

  getInfo () {
    // As seen in Chrome: just the two ids, the same for every board of a kind.
    return { usbVendorId: this.#vendor, usbProductId: 0x1001 };
  }

  // Pretends another tab has the port open (or lets go of it).
  set heldElsewhere (held) {
    this.#heldElsewhere = held;
  }

  async open ({ baudRate } = {}) {
    if (!baudRate) throw new TypeError('open() needs a baudRate');
    if (!this.connected || this.#heldElsewhere || this.readable) {
      throw ERRORS.cantOpen();
    }
    this.readable = new ReadableStream({
      start: controller => {
        this.#controller = controller;
      },
    });
    this.writable = new WritableStream({
      write: chunk => this.board.heard(decoder.decode(chunk)),
    });
    this.board.opened(text => this.#say(text));
  }

  async close () {
    if (this.readable?.locked || this.writable?.locked) {
      throw new TypeError("Failed to execute 'close' on 'SerialPort': " +
        'Cannot cancel a locked stream');
    }
    this.board.closed();
    this.readable = null;
    this.writable = null;
    this.#controller = null;
  }

  // The board was unplugged: reading fails, and the port is dead.
  unplugged () {
    this.connected = false;
    try {
      this.#controller?.error(ERRORS.lost());
    } catch {
      // Already closed.
    }
    this.board.closed();
  }

  // Bytes from the board reach the page.
  #say (text) {
    try {
      this.#controller?.enqueue(encoder.encode(text));
    } catch {
      // The page has stopped reading.
    }
  }
}


/**
 * The parts every pretend board shares: it gets a say() function while
 * its port is open, and hears whole lines.
 *
 * @param {function(string, function(string): void): void} onLine
 * @returns {object} a board
 */
function board (onLine) {
  let say = null;
  let partial = '';
  const self = {
    // Lines it heard from the page, for tests to check.
    heardLines: [],
    // Text it will pour out when next opened (written while nobody read).
    backlog: '',
    opened (fn) {
      say = fn;
      if (self.backlog) {
        say(self.backlog);
        self.backlog = '';
      }
    },
    closed () {
      say = null;
    },
    heard (text) {
      partial += text;
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        self.heardLines.push(line);
        onLine(line, text => say?.(text));
      }
    },
    // Sends text to the page now, if the port is open.
    say (text) {
      say?.(text);
    },
  };
  return self;
}


/**
 * A pretend hub, speaking the protocol in docs/HUB.md.
 *
 * Tests can change how it behaves through the returned object:
 * - hub.queue, chip, usb, mac, uptime: what its report says
 * - hub.acks: MACs whose radio acks unicasts (others get ok:false)
 * - hub.mute: true to stop answering (but keep hearing)
 * - hub.splitAnswers: true to send each answer in two pieces
 * - hub.radio(from, message, rssi): a device's message arrives over the radio
 * - hub.restart(): starts again from uptime 0, sending a report
 *
 * @param {object} [options] initial report fields
 * @returns {object}
 */
function makeHub (options = {}) {
  const hub = board((line, say) => {
    if (hub.mute) return;
    const match = /^(\S+)(?: id=(\d+))?(?: (.*))?$/.exec(line);
    if (!match) return;
    const [, pipe, idText, rest = ''] = match;
    const id = idText === undefined ? undefined : Number(idText);
    const answer = message => {
      const json = JSON.stringify(id === undefined ? message :
        { ev: message.ev, id, ...message });
      if (hub.splitAnswers) {
        const half = Math.floor(json.length / 2);
        say(json.slice(0, half));
        say(json.slice(half) + '\n');
      } else {
        say(json + '\n');
      }
    };
    const set = /^(room|name|url)=(.*)$/.exec(rest);
    if (pipe === 'hub' && rest === 'status') {
      answer(hub.report());
    } else if (pipe === 'hub' && set) {
      // name and url only on a hub that starts its own USB (docs/HUB.md)
      if (set[1] !== 'room' && hub.usb !== 'otg') {
        answer({ ev: 'error', error: 'unsupported' });
      } else {
        hub[set[1]] = set[2];
        answer(hub.report());
      }
    } else if (pipe === 'hub' && rest === 'restart-usb') {
      if (hub.usb !== 'otg') {
        answer({ ev: 'error', error: 'unsupported' });
      } else {
        answer(hub.report());
        hub.usbRestarts++;
        hub.onRestartUsb();
      }
    } else if (pipe === 'espnow') {
      const [address, ...words] = rest.split(' ');
      hub.sent.push({ to: address, message: words.join(' ') });
      answer(address === '*' ? { ev: 'sent' } :
        { ev: 'sent', ok: hub.acks.includes(address) });
    } else {
      answer({ ev: 'error', error: 'unknown pipe' });
    }
  });
  Object.assign(hub, {
    queue: 8,
    chip: 'esp32c3',
    usb: 'jtag',
    mac: '02:00:00:00:00:AA',
    room: '',
    name: '',
    url: '',
    // How many times it was asked to restart its USB, and what a test does
    // then (unplug and replug its port, say).
    usbRestarts: 0,
    onRestartUsb () {},
    uptime: 60000,
    acks: [],
    mute: false,
    splitAnswers: false,
    // Every espnow request it carried: { to: '*' | mac, message }.
    sent: [],
    report () {
      return {
        ev: 'hub', kind: 'hub', protocol: 1, firmware: '0.1.0',
        chip: hub.chip, usb: hub.usb, mac: hub.mac, channel: 1,
        queue: hub.queue, room: hub.room, name: hub.name, url: hub.url,
        radio: true, dropped: 0, uptime: hub.uptime,
      };
    },
    radio (from, message, rssi = -60) {
      hub.say(JSON.stringify({ ev: 'espnow', from, rssi, message }) + '\n');
    },
    restart () {
      hub.uptime = 50;
      hub.say(JSON.stringify(hub.report()) + '\n');
    },
  }, options);
  return hub;
}


/**
 * A pretend Listener: answers any line with an error, ending lines with
 * a carriage return and newline, as the real one does.
 *
 * @returns {object}
 */
function makeListener () {
  return board((line, say) => {
    say('{"ev":"error","error":"unknown command"}\r\n');
  });
}


// A board that never says anything.
function makeSilent () {
  return board(() => {});
}


// A board that answers everything with noise.
function makeJunk () {
  return board((line, say) => say('\x00\xff garbage {not json\n'));
}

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

class FakeHub {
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
const KELVIN = /^(\d+(?:\.\d+)?)K$/i;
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
  const kelvin = KELVIN.exec(text);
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
 * names.mjs: a made-up name for every board, like `cheerful-coral-ghost`,
 * worked out from its MAC (arduino/src/SceneMachineNames.h says why).
 *
 * Three words, one for each of the MAC's last three bytes: an adjective, a
 * color, material, place or weather, and a noun: an animal, a fantasy
 * creature or an adventurer. The lists are the Arduino library's, word for
 * word, and docs/test-vectors/names.json holds both to them. Each list is
 * the 256 most common words of its kind that suit, ranked by how often
 * they're used in English (wordfreq's scores), so they're easy to read and
 * spell. Their order is the meaning, so a word is never moved or
 * changed.
 */

const ADJECTIVES = Object.freeze([
  'ace', 'agile', 'alert', 'ancient', 'bold', 'bouncy', 'brave', 'breezy',
  'bright', 'brilliant', 'brisk', 'bubbly', 'bumpy', 'busy', 'calm',
  'candid', 'chatty', 'cheeky', 'cheerful', 'cheery', 'chill', 'chunky',
  'clean', 'clear', 'clever', 'cloudy', 'clumsy', 'cold', 'comfy', 'cool',
  'cosmic', 'cozy', 'crafty', 'crazy', 'creepy', 'crisp', 'cuddly',
  'curious', 'curly', 'cute', 'dainty', 'daring', 'dark', 'dashing', 'deep',
  'dizzy', 'dreamy', 'dry', 'dusty', 'eager', 'easy', 'edgy', 'epic',
  'exotic', 'fabulous', 'fair', 'famous', 'fancy', 'fast', 'fearless',
  'feisty', 'fierce', 'fiery', 'fine', 'flashy', 'floppy', 'fluffy', 'foggy',
  'fond', 'free', 'fresh', 'friendly', 'frosty', 'frozen', 'fruity', 'fun',
  'funky', 'funny', 'furry', 'fussy', 'fuzzy', 'gentle', 'giant', 'giddy',
  'glad', 'glossy', 'glowing', 'golden', 'goofy', 'grand', 'great', 'groovy',
  'grumpy', 'hairy', 'hale', 'handy', 'happy', 'hardy', 'hasty', 'hearty',
  'heavy', 'hefty', 'hidden', 'honest', 'hopeful', 'huge', 'humble',
  'hungry', 'icy', 'jazzy', 'jolly', 'joyful', 'jumbo', 'keen', 'kind',
  'leafy', 'lean', 'light', 'lively', 'lofty', 'loose', 'loud', 'lovely',
  'loyal', 'lucid', 'lucky', 'lush', 'magic', 'meek', 'mega', 'mellow',
  'merry', 'mighty', 'mild', 'mini', 'misty', 'modest', 'moody', 'muddy',
  'mystic', 'narrow', 'neat', 'nice', 'nifty', 'nimble', 'noble', 'noisy',
  'nutty', 'odd', 'patient', 'peaceful', 'perky', 'playful', 'plush',
  'polished', 'polite', 'posh', 'pretty', 'proud', 'puffy', 'pure', 'quick',
  'quiet', 'quirky', 'radiant', 'rainy', 'rapid', 'rare', 'ready', 'regal',
  'rich', 'rocky', 'rosy', 'rough', 'round', 'rowdy', 'royal', 'rugged',
  'rustic', 'safe', 'salty', 'sandy', 'sassy', 'savvy', 'serene', 'shaggy',
  'sharp', 'shining', 'shiny', 'shy', 'silent', 'silky', 'silly', 'simple',
  'sleek', 'sleepy', 'slick', 'slim', 'slow', 'sly', 'smart', 'smiley',
  'smooth', 'snappy', 'sneaky', 'snowy', 'snug', 'soft', 'solar', 'solid',
  'sonic', 'speedy', 'spicy', 'spooky', 'sporty', 'steady', 'stellar',
  'stormy', 'stout', 'strong', 'sturdy', 'sunny', 'super', 'sweet', 'swift',
  'tall', 'tame', 'tasty', 'tender', 'thirsty', 'tidy', 'tiny', 'tough',
  'tricky', 'trim', 'trusty', 'unique', 'upbeat', 'urban', 'vast', 'velvet',
  'vivid', 'wacky', 'warm', 'wavy', 'wee', 'wicked', 'wild', 'windy', 'wise',
  'witty', 'wobbly', 'wooden', 'woolly', 'worthy', 'young',
]);

const MODIFIERS = Object.freeze([
  'alpine', 'amber', 'aqua', 'arctic', 'ash', 'auburn', 'aurora', 'autumn',
  'azure', 'bamboo', 'bay', 'bayou', 'beach', 'beige', 'berry', 'birch',
  'black', 'blaze', 'blue', 'bluff', 'bog', 'brass', 'breeze', 'brick',
  'bronze', 'brook', 'brown', 'butte', 'butter', 'canal', 'canyon',
  'caramel', 'castle', 'cave', 'cavern', 'cedar', 'chalk', 'charcoal',
  'cherry', 'chrome', 'cinnamon', 'citrus', 'clay', 'cliff', 'cloud', 'coal',
  'coast', 'cobalt', 'cocoa', 'coffee', 'comet', 'copper', 'coral', 'cosmos',
  'cotton', 'cove', 'crater', 'cream', 'creek', 'crimson', 'crystal',
  'cyclone', 'dale', 'dawn', 'daylight', 'delta', 'denim', 'desert', 'dew',
  'diamond', 'disco', 'dotted', 'dune', 'dusk', 'ebony', 'echo', 'eclipse',
  'ember', 'emerald', 'fern', 'fire', 'flame', 'fleece', 'fog', 'forest',
  'frost', 'galaxy', 'garden', 'garnet', 'ginger', 'glacier', 'glass',
  'glen', 'glitter', 'gold', 'gorge', 'granite', 'grape', 'gray', 'green',
  'grotto', 'grove', 'gust', 'hail', 'harbor', 'haze', 'heath', 'highland',
  'hill', 'honey', 'ice', 'indigo', 'inlet', 'iris', 'iron', 'island',
  'isle', 'ivory', 'jade', 'jazz', 'jungle', 'khaki', 'lace', 'lagoon',
  'lake', 'lava', 'leather', 'lemon', 'lilac', 'lime', 'linen', 'lunar',
  'maple', 'marble', 'marina', 'maroon', 'marsh', 'meadow', 'mesa',
  'midnight', 'mint', 'mist', 'mocha', 'monsoon', 'moon', 'moor', 'moss',
  'mountain', 'mustard', 'navy', 'nebula', 'neon', 'nickel', 'night', 'noon',
  'nova', 'oak', 'oasis', 'ocean', 'olive', 'onyx', 'opal', 'orange',
  'orchard', 'orchid', 'paisley', 'pastel', 'pasture', 'peach', 'peak',
  'pearl', 'pine', 'pink', 'plaid', 'platinum', 'plum', 'polar', 'polka',
  'pond', 'poppy', 'prairie', 'pumpkin', 'purple', 'quartz', 'rain',
  'rainbow', 'rapids', 'ravine', 'red', 'reef', 'ridge', 'river', 'rock',
  'rose', 'ruby', 'rust', 'saffron', 'sage', 'sand', 'satin', 'scarlet',
  'sea', 'shadow', 'shore', 'silk', 'silver', 'sky', 'slate', 'smoke',
  'snow', 'spark', 'spotty', 'spring', 'star', 'steel', 'stone', 'storm',
  'stream', 'striped', 'suede', 'summer', 'summit', 'sun', 'sunrise',
  'sunset', 'sunshine', 'surf', 'swamp', 'tan', 'teal', 'thunder', 'tide',
  'tin', 'titanium', 'tundra', 'tweed', 'twilight', 'upland', 'vale',
  'valley', 'village', 'vineyard', 'violet', 'volcano', 'walnut', 'wave',
  'white', 'willow', 'wind', 'wine', 'winter', 'wood', 'woods', 'wool',
  'yellow', 'zinc',
]);

const NOUNS = Object.freeze([
  'alien', 'ant', 'ape', 'archer', 'badger', 'bandit', 'bard', 'baron',
  'bat', 'beagle', 'bear', 'beast', 'beaver', 'bee', 'beetle', 'bird',
  'bison', 'boa', 'boar', 'buffalo', 'bug', 'bull', 'bunny', 'butterfly',
  'calf', 'camel', 'canary', 'captain', 'cat', 'centaur', 'champ', 'chef',
  'chick', 'chicken', 'chimp', 'clam', 'cleric', 'cobra', 'cod', 'collie',
  'colt', 'condor', 'cop', 'cougar', 'cow', 'cowboy', 'coyote', 'crab',
  'crane', 'cricket', 'croc', 'crow', 'cub', 'cyborg', 'cyclops', 'deer',
  'dino', 'dog', 'dolphin', 'donkey', 'dove', 'dragon', 'drake', 'druid',
  'drummer', 'duck', 'duke', 'dwarf', 'eagle', 'eel', 'elephant', 'elf',
  'elk', 'emu', 'explorer', 'fairy', 'falcon', 'fawn', 'ferret', 'finch',
  'fish', 'flea', 'fox', 'frog', 'gargoyle', 'genie', 'ghost', 'ghoul',
  'giraffe', 'gnome', 'gnu', 'goat', 'goblin', 'golem', 'goose', 'gorilla',
  'griffin', 'grizzly', 'gull', 'hamster', 'hare', 'hawk', 'hen', 'hermit',
  'hero', 'heron', 'hippo', 'hog', 'hornet', 'horse', 'hound', 'hunter',
  'husky', 'hydra', 'imp', 'impala', 'jaguar', 'jester', 'kitten', 'kitty',
  'kiwi', 'knight', 'koala', 'kraken', 'lamb', 'lark', 'leopard', 'lion',
  'lizard', 'llama', 'lobster', 'lynx', 'mage', 'mammoth', 'mare', 'mermaid',
  'mink', 'minotaur', 'mole', 'monk', 'monkey', 'monster', 'moose', 'moth',
  'mouse', 'mule', 'mustang', 'newt', 'ninja', 'nomad', 'nymph', 'octopus',
  'ogre', 'orc', 'otter', 'outlaw', 'owl', 'ox', 'oyster', 'paladin',
  'panda', 'panther', 'parrot', 'pegasus', 'penguin', 'perch', 'phoenix',
  'pig', 'pigeon', 'pilot', 'pioneer', 'piper', 'pirate', 'pixie', 'pony',
  'poodle', 'pug', 'puma', 'pup', 'puppy', 'python', 'quail', 'rabbit',
  'raccoon', 'ram', 'ranger', 'rat', 'raven', 'rhino', 'robin', 'robot',
  'rogue', 'ronin', 'rooster', 'rover', 'sailor', 'salmon', 'samurai',
  'scout', 'seal', 'serpent', 'shark', 'sheep', 'sheriff', 'shrimp', 'siren',
  'skunk', 'sloth', 'slug', 'snail', 'snake', 'sorcerer', 'sparrow',
  'specter', 'sphinx', 'spider', 'spirit', 'sprite', 'spy', 'squid',
  'squire', 'squirrel', 'stag', 'swallow', 'swan', 'thief', 'tiger', 'titan',
  'toad', 'troll', 'trout', 'tuna', 'turkey', 'turtle', 'unicorn', 'vampire',
  'viking', 'viper', 'voyager', 'walrus', 'warden', 'warlock', 'wasp',
  'weasel', 'whale', 'witch', 'wizard', 'wolf', 'worm', 'wraith', 'wren',
  'wyvern', 'yak', 'yeti', 'zebra', 'zombie',
]);

/**
 * A board's nickname, from its MAC.
 *
 * @example
 * nicknameFor('AA:BB:CC:12:34:56')   // 'cheerful-coral-ghost'
 *
 * @param {string} mac six hex bytes, colon-separated, either case
 * @returns {string}
 * @throws {TypeError} if it isn't a MAC
 */
function nicknameFor (mac) {
  if (typeof mac !== 'string' || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac)) {
    throw new TypeError(`Not a MAC: ${mac}`);
  }
  const bytes = mac.split(':').map(byte => parseInt(byte, 16));
  return `${ADJECTIVES[bytes[3]]}-${MODIFIERS[bytes[4]]}-${NOUNS[bytes[5]]}`;
}

/**
 * FakeDevice.mjs: a pretend Scene Machine device, for the setup tests.
 *
 * It answers the setup messages the way the Arduino library does
 * (arduino/src/SceneMachineDevice.cpp, takeCommand()): `who` with `iam` and
 * its settings, `pair`, `unpair`, `cfg` and `blink`. It obeys only its hub
 * once paired, as a real one does. Several can share one FakeHub:
 *
 *   const devices = [new FakeDevice(hub, MAC_A), new FakeDevice(hub, MAC_B)];
 *   FakeDevice.answerFor(hub, devices);
 *
 * Its answers come a moment later (on the next turn of the event loop), not
 * after a random wait: the tests move a FakeClock past any listening time.
 */


// The hub's MAC, as the fake hub's devices hear it.
const HUB_MAC = '02:00:00:00:00:0A';

// A pretend public key, 43 characters as a real one is.
const PUBLIC_KEY = 'x'.repeat(43);

class FakeDevice {
  // What it was told to show: every state message, and blinks.
  states = [];
  blinks = 0;

  // Set to true to make it ignore everything, like a device out of range.
  silent = false;

  // Its firmware, for updates: name, board and version, and the publisher
  // signature it takes (a real device checks ECDSA; this one compares).
  firmware = { name: 'hello-leds', board: 'esp32c3', version: '1.0.0' };
  goodSignature = 'S'.repeat(86);

  // An update: the image it expects (a real one checks the SHA-256), what
  // has come, and chunks to lose on purpose (by number, once each).
  expectImage = null;
  received = [];
  loseChunks = new Set();
  updated = false;
  #update = null;      // { size, signed } while one is under way
  #chunksSince = 0;
  #chunkCount = 0;

  #hub;
  #mac;
  #defaults;
  #settings;
  #kept;
  #pairedTo = null;
  #room = null;
  #lastWho = null;

  /**
   * @param {object} hub a FakeHub
   * @param {string} mac
   * @param {object} [defaults] its sketch's settings, name and tags
   *   included; the name is its nickname if not given
   */
  constructor (hub, mac, defaults = {}) {
    this.#hub = hub;
    this.#mac = mac;
    this.nickname = nicknameFor(mac);
    this.#defaults = { name: this.nickname, tags: [], pixels: 3, order: 'grb',
      power: 0, reversed: 0, window: 0, ...defaults };
    this.#settings = { ...this.#defaults };
    this.#kept = { ...this.#defaults };
  }

  /**
   * Has every device hear what the fake hub sends.
   *
   * @param {object} hub
   * @param {FakeDevice[]} devices
   */
  static answerFor (hub, devices) {
    hub.onSend(sent => {
      for (const device of devices) device.hear(sent, HUB_MAC);
    });
  }

  // Its settings now, and what it would come back with after a power cut.
  get settings () {
    return { ...this.#settings };
  }

  get kept () {
    return { ...this.#kept };
  }

  get paired () {
    return this.#pairedTo !== null;
  }

  get room () {
    return this.#room;
  }

  /**
   * Pairs it with another hub, as if that room had taken it.
   *
   * @param {string} hubMac
   * @param {string} room
   */
  pairElsewhere (hubMac, room) {
    this.#pairedTo = hubMac;
    this.#room = room;
  }

  /**
   * One message from the hub, if it's to everyone or to this device.
   *
   * @param {{to: string, message: string}} sent
   * @param {string} from the sending hub's MAC
   */
  hear ({ to, message, chunk }, from) {
    if (this.silent || (to !== '*' && to !== this.#mac)) return;
    if (chunk) {
      this.#takeChunk(chunk);
      return;
    }
    const said = decodeMessage(message);
    const mine = this.#pairedTo === null || this.#pairedTo === from;
    if (said.seq !== undefined) {
      if (mine) this.states.push(said);
      return;
    }
    if (said.who !== undefined) {
      if (said.who === this.#lastWho) return;
      this.#lastWho = said.who;
      this.#answerWho(from);
    } else if (said.blink !== undefined) {
      this.blinks++;
    } else if (said.upd !== undefined) {
      if (mine) this.#takeUpdate(said);
    } else if (said.pair === 1) {
      // Only while in no room, and only with a locked key to unlock.
      if (this.#pairedTo !== null || said.key === undefined) return;
      this.#pairedTo = from;
      this.#room = said.room ?? null;
      this.#answerWho(from);
    } else if (!mine) ; else if (said.room !== undefined && Object.keys(said).length === 1) {
      if (this.#pairedTo === null) return;
      this.#room = said.room;
      this.#answerWho(from);
    } else if (said.unpair === 1) {
      // Its answer is still signed, with the key it's about to forget.
      this.#pairedTo = null;
      this.#room = null;
      this.#settings = { ...this.#defaults };
      this.#kept = { ...this.#defaults };
      this.#answerWho(from, 'ok');
    } else if (said.cfg !== undefined) {
      const { cfg, keep, reset, clear, ...changes } = said;
      for (const key of [reset ?? []].flat()) {
        if (key in this.#defaults) this.#settings[key] = this.#defaults[key];
      }
      for (const key of [clear ?? []].flat()) {
        if (key === 'tags') this.#settings.tags = [];
      }
      for (const [key, value] of Object.entries(changes)) {
        if (key in this.#settings) this.#settings[key] = value;
      }
      if (keep === 1) this.#kept = { ...this.#settings };
      this.#sendSettings();
    }
  }

  // An update's start or signature, as SceneMachineDevice::takeUpdate().
  #takeUpdate (said) {
    if (said.upd === 'sig') {
      if (!this.#update) return;
      if (said.sig !== this.goodSignature) {
        this.#update = null;
        this.#say('upd=no&why=sig');
        return;
      }
      this.#update.signed = true;
      this.#say(`upd=ok&have=${this.received.length}`);
      return;
    }
    const { name, board, version } = this.firmware;
    let why = null;
    if (String(said.upd) !== name) why = 'name';
    else if (said.board !== board) why = 'board';
    else if (String(said.v) < version && said.down !== 1) why = 'older';
    if (why) {
      this.#say(`upd=no&why=${why}`);
      return;
    }
    if (this.#update?.size === said.size && this.#update.signed) {
      this.#say(`upd=ok&have=${this.received.length}`);   // carry on
      return;
    }
    this.#update = { size: said.size, signed: false };
    this.received = [];
  }

  // A chunk, as SceneMachineDevice::takeChunk(): only the next in order.
  #takeChunk ({ offset, base64 }) {
    if (!this.#update?.signed) return;
    const number = this.#chunkCount++;
    if (this.loseChunks.delete(number)) return;
    if (offset !== this.received.length) {
      this.#say(`upd=have&have=${this.received.length}`);
      return;
    }
    const text = atob(base64.replace(/-/g, '+').replace(/_/g, '/'));
    for (const c of text) this.received.push(c.charCodeAt(0));
    if (this.received.length === this.#update.size) {
      const same = this.expectImage &&
        this.expectImage.every((b, i) => b === this.received[i]);
      this.#update = null;
      if (!same) {
        this.#say('upd=no&why=hash');
        return;
      }
      this.updated = true;
      this.#say('upd=done');
      return;
    }
    if (++this.#chunksSince >= 16) {
      this.#chunksSince = 0;
      this.#say(`upd=have&have=${this.received.length}`);
    }
  }

  // Answers who's there: iam, then its settings.
  #answerWho (asker, auth) {
    let paired = 'none';
    if (this.#pairedTo !== null) {
      paired = this.#pairedTo === asker ? 'here' : 'other';
    }
    const iam = { iam: this.nickname, board: this.firmware.board,
      lib: '0.3.0', fw: this.firmware.version, fwname: this.firmware.name,
      flash: 4, paired, type: 'led' };
    if (this.#room) iam.room = this.#room;
    if (this.#pairedTo === null) iam.pk = PUBLIC_KEY;
    this.#say(encodeMessage(iam), auth);
    this.#sendSettings(auth);
  }

  // Sends its settings in two parts, as a long list would come.
  #sendSettings (auth) {
    const entries = Object.entries(this.#settings)
      .filter(([, value]) => !(Array.isArray(value) && value.length === 0));
    const half = Math.ceil(entries.length / 2);
    const parts = [entries.slice(0, half), entries.slice(half)];
    parts.forEach((part, i) => this.#say(encodeMessage({
      cfg: i + 1, of: 2, ...Object.fromEntries(part),
    }), auth));
  }

  // Says something, as the hub would pass it up: signed and checked
  // (auth 'ok') once it's paired with that hub, unsigned before.
  #say (message, auth = this.#pairedTo === HUB_MAC ? 'ok' : 'none') {
    setTimeout(() => this.#hub.deviceSays(this.#mac, message, -60, auth), 0);
  }
}

/**
 * FakeClock.mjs: a clock for tests, which only moves when a test says so.
 *
 * The SDK asks a clock for the time and to wait (js/internal/clock.mjs).
 * With this one, nothing happens on its own: a test calls
 * await clock.advance(1000) to jump one second ahead, and every timer due by
 * then runs, in order. So "the refresh one second later" or "a timeout after
 * two seconds" are tested instantly and the same way every time.
 */

class FakeClock {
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

export { ERRORS, FakeClock, FakeDevice, FakeHub, FakePort, FakeSerial, HUB_MAC, makeHub, makeJunk, makeListener, makeSilent };
