/**
 * message.test.mjs: tests for js/internal/message.mjs, the code that turns
 * objects into messages for devices, and back.
 *
 * - The shared test vectors (docs/test-vectors/messages.json): examples of
 *   objects and the exact message each must become, or the exact error. The
 *   same file tests the Arduino side (arduino/tests/message_test.py), so both
 *   agree.
 * - Values plain JSON can't hold (NaN, undefined), tested here instead.
 * - toMessage() and fromMessage(), the friendlier wrappers.
 * - Round trips: object to message and back gives the same thing.
 * - Fuzzing: thousands of random objects, each of which must either become a
 *   valid message that round-trips or be refused with one of the two errors.
 */
import { test } from './runner.mjs';
import {
  encodeMessage, decodeMessage, toMessage, fromMessage, RESERVED, MAX_MESSAGE,
} from '../internal/message.mjs';
import { seededRandom, randomFlat } from './fuzz.mjs';
import vectors from '../../docs/test-vectors/messages.json' with {
  type: 'json',
};

const ERRORS = { TypeError, RangeError };
const NAME_KEYS = ['toName', 'toType', 'toTags', 'evt'];

// ---- The shared vectors (docs/test-vectors/messages.json) ----

for (const v of vectors.encode) {
  test(`encode: ${v.name}`, assert => {
    if (v.error) {
      assert.throws(() => encodeMessage(v.input), ERRORS[v.error]);
    } else {
      const message = encodeMessage(v.input);
      assert.equal(message, v.message);
      assert.equal(encodeMessage(decodeMessage(message)), message,
        'round trip');
    }
  });
}

for (const v of vectors.decode) {
  test(`decode: ${v.name}`, assert => {
    if (v.error) {
      assert.throws(() => decodeMessage(v.message), ERRORS[v.error]);
    } else {
      assert.deepEqual(decodeMessage(v.message), v.output);
    }
  });
}

test('vectors: the limit matches MAX_MESSAGE', assert => {
  assert.equal(vectors.maxMessage, MAX_MESSAGE);
});

// ---- Values JSON can't express ----

test('encode: NaN, Infinity, BigInt, functions, symbols refused', assert => {
  for (const bad of [NaN, Infinity, -Infinity, 10n, () => 1, Symbol('x')]) {
    assert.throws(() => encodeMessage({ x: bad }), TypeError,
      String(typeof bad));
  }
});

test('encode: undefined is left out, like null', assert => {
  assert.equal(encodeMessage({ effect: 'off', x: undefined }), 'effect=off');
});

test('encode: a class instance is refused, as value or object', assert => {
  assert.throws(() => encodeMessage({ x: new Date(0) }), TypeError);
  assert.throws(() => encodeMessage(new Map()), TypeError);
  assert.throws(() => encodeMessage(null), TypeError);
  assert.throws(() => encodeMessage([1]), TypeError);
});

test('decode: a non-string is refused', assert => {
  assert.throws(() => decodeMessage(42), TypeError);
  assert.throws(() => decodeMessage(undefined), TypeError);
});

// ---- toMessage and fromMessage ----

test('toMessage: the doc examples', assert => {
  assert.equal(
    toMessage({
      seq: 1042,
      filter: { tags: ['odd'] },
      values: { effect: 'flame', color: '#FF3300', fade: 200 },
    }),
    'seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200');
  assert.equal(
    toMessage({
      seq: 1043,
      filter: { type: 'strip', tags: ['over', 'odd'] },
      values: { effect: 'throb', speed: 0.6 },
    }),
    'seq=1043&toType=strip&toTags=odd,over&effect=throb&speed=0.6');
  assert.equal(
    toMessage({ seq: 1044, values: { effect: 'off' } }),
    'seq=1044&effect=off');
  assert.equal(
    toMessage({
      seq: 1045,
      filter: { name: 'vault-lock' },
      values: { locked: false },
      ack: true,
    }),
    'seq=1045&toName=vault-lock&ack=1&locked=0');
});

test('toMessage: tags are sorted and de-duplicated', assert => {
  const filter = { tags: ['over', 'odd', 'over'] };
  assert.equal(
    toMessage({ seq: 1, filter, values: { e: 1 } }),
    'seq=1&toTags=odd,over&e=1');
});

test('toMessage: a one-tag filter is a single value', assert => {
  assert.equal(
    toMessage({ seq: 1, filter: { tags: ['odd'] }, values: { e: 1 } }),
    'seq=1&toTags=odd&e=1');
});

test('toMessage: bad filters are refused', assert => {
  const bad = {
    'tags as a string': { tags: 'over,odd' },
    'empty tags': { tags: [] },
    'unknown field': { room: 'x' },
    'bad name': { name: 'a b' },
    'comma in a tag': { tags: ['a,b'] },
  };
  for (const [why, filter] of Object.entries(bad)) {
    assert.throws(
      () => toMessage({ seq: 1, filter, values: { e: 1 } }), TypeError, why);
  }
});

test('toMessage: reserved keys are refused in values', assert => {
  for (const key of RESERVED) {
    assert.throws(
      () => toMessage({ seq: 1, values: { [key]: 5 } }), TypeError, key);
  }
});

test('toMessage: seq is required', assert => {
  assert.throws(() => toMessage({ values: { effect: 'off' } }), TypeError);
});

test('fromMessage: a state comes back in toMessage\'s shape', assert => {
  const message =
    'seq=1043&toType=strip&toTags=odd,over&effect=throb&speed=0.6';
  assert.deepEqual(fromMessage(message), {
    seq: 1043,
    filter: { type: 'strip', tags: ['odd', 'over'] },
    values: { effect: 'throb', speed: 0.6 },
  });
});

test('fromMessage: one tag still comes back as a list', assert => {
  assert.deepEqual(
    fromMessage('seq=1&toTags=odd&effect=off').filter, { tags: ['odd'] });
});

test('fromMessage: no filter means an empty one', assert => {
  assert.deepEqual(
    fromMessage('seq=1044&effect=off'),
    { seq: 1044, filter: {}, values: { effect: 'off' } });
});

test('fromMessage: device messages', assert => {
  assert.deepEqual(
    fromMessage('ack=1045&name=vault-lock'),
    { ack: 1045, filter: {}, values: { name: 'vault-lock' } });
  assert.deepEqual(
    fromMessage('evt=solved&es=3071&tries=4'),
    { evt: 'solved', es: 3071, filter: {}, values: { tries: 4 } });
  assert.deepEqual(
    fromMessage('rep=1&battery=40&drawer=open'),
    { rep: 1, filter: {}, values: { battery: 40, drawer: 'open' } });
  assert.deepEqual(
    fromMessage('got=3071'),
    { got: 3071, filter: {}, values: {} });
});

test('toMessage and fromMessage round trip', assert => {
  const message = {
    seq: 7,
    filter: { name: 'over-03', type: 'strip', tags: ['odd'] },
    values: { effect: 'stripes', starts: ['0%', '50%'] },
  };
  assert.deepEqual(fromMessage(toMessage(message)), message);
});

// ---- Round trips and fuzzing ----


/**
 * What decodeMessage(encodeMessage(flat)) should give, worked out
 * independently of message.mjs from the rules in docs/MESSAGE_FORMAT.md.
 *
 * @param {Object<string, *>} flat
 * @returns {Object<string, *>}
 */
function normalize (flat) {
  const out = {};
  for (const [key, value] of Object.entries(flat)) {
    if (value === null || value === undefined) continue;
    // Names are kept exactly; everything else follows the value rules.
    const one = NAME_KEYS.includes(key) ? String : normalizeItem;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      const items = value.map(one);
      out[key] = items.length === 1 ? items[0] : items;
    } else {
      out[key] = one(value);
    }
  }
  return out;
}


/**
 * @param {*} item
 * @returns {string|number}
 */
function normalizeItem (item) {
  if (typeof item === 'boolean') return item ? 1 : 0;
  if (typeof item === 'number') return Number(item.toFixed(3)) || 0;
  let text = item;
  if (/^#[0-9a-f]{6}$/i.test(text)) {
    text = text.slice(1).toLowerCase();   // a color; may then read as a number
  } else if (/^\d+k$/i.test(text)) {
    return `${Number(text.slice(0, -1))}k`;
  } else if (/%$/.test(text)) {
    return `${Number(Number(text.slice(0, -1)).toFixed(2))}%`;
  }
  if (/^(?!-0$)-?(0|[1-9]\d*)(\.\d*[1-9])?$/.test(text)) return Number(text);
  return text;
}


/**
 * Runs the fuzz properties for one seed.
 *
 * @param {import('./runner.mjs').Assert} assert
 * @param {number} seed
 * @param {number} cases
 */
function fuzz (assert, seed, cases) {
  const random = seededRandom(seed);
  let encoded = 0;
  for (let i = 0; i < cases; i++) {
    const where = `seed ${seed}, case ${i}`;
    const flat = randomFlat(random);
    let message;
    try {
      message = encodeMessage(flat);
    } catch (error) {
      if (!(error instanceof TypeError) && !(error instanceof RangeError)) {
        assert.fail(where,
          `threw ${error?.constructor?.name}: ${error.message}`);
      }
      continue;
    }
    encoded++;
    const allowed = /^[A-Za-z0-9._\-=&,%]+$/;
    if (message.length > MAX_MESSAGE || !allowed.test(message)) {
      assert.fail(where, `bad message ${message}`);
      continue;
    }
    const decoded = decodeMessage(message);
    if (encodeMessage(decoded) !== message) {
      assert.fail(where, `encode(decode(message)) changed ${message}`);
    }
    assert.deepEqual(decoded, normalize(flat), `${where}, message ${message}`);
  }
  assert.ok(encoded > cases / 10, `seed ${seed}: only ${encoded} of ` +
    `${cases} cases encoded; the generator needs more valid values`);
}

test('fuzz: 5,000 cases, fixed seed', assert => {
  fuzz(assert, 20261127, 5000);
});

test('fuzz: 2,000 cases, a new seed each run', assert => {
  const seed = Date.now() % 1000000007;
  fuzz(assert, seed, 2000);
  if (assert.failures.length) {
    assert.fail('', `to reproduce, run fuzz with seed ${seed}`);
  }
});
