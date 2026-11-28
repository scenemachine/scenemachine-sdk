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
export const MAX_MESSAGE = 195;

// Keys the SDK and devices use for their own bookkeeping, in the order a
// message lists them.
export const RESERVED = Object.freeze([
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
export function encodeMessage (flat) {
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
export function decodeMessage (message) {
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
export function toMessage (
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
export function fromMessage (message) {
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
