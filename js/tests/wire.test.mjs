/**
 * Tests for js/internal/wire.mjs: the shared vectors, the structured wrappers,
 * values JSON can't express, round trips, and fuzzing.
 */
import { test } from './runner.mjs';
import { encodeLine, decodeLine, toWire, fromWire, RESERVED, MAX_LINE } from '../internal/wire.mjs';
import { seededRandom, randomFlat } from './fuzz.mjs';
import vectors from '../../docs/test-vectors/wire.json' with { type: 'json' };

const ERRORS = { TypeError, RangeError };
const NAME_KEYS = ['toName', 'toType', 'toTags', 'evt'];

// ---- The shared vectors (docs/test-vectors/wire.json) ----

for (const v of vectors.encode) {
  test(`encode: ${v.name}`, assert => {
    if (v.error) {
      assert.throws(() => encodeLine(v.input), ERRORS[v.error]);
    } else {
      const line = encodeLine(v.input);
      assert.equal(line, v.line);
      assert.equal(encodeLine(decodeLine(line)), line, 'round trip');
    }
  });
}

for (const v of vectors.decode) {
  test(`decode: ${v.name}`, assert => {
    if (v.error) {
      assert.throws(() => decodeLine(v.line), ERRORS[v.error]);
    } else {
      assert.deepEqual(decodeLine(v.line), v.output);
    }
  });
}

test('vectors: the limit matches MAX_LINE', assert => {
  assert.equal(vectors.maxLine, MAX_LINE);
});

// ---- Values JSON can't express ----

test('encode: NaN, Infinity, BigInt, functions and symbols are refused', assert => {
  for (const bad of [NaN, Infinity, -Infinity, 10n, () => 1, Symbol('x')]) {
    assert.throws(() => encodeLine({ x: bad }), TypeError, String(typeof bad));
  }
});

test('encode: undefined is left out, like null', assert => {
  assert.equal(encodeLine({ effect: 'off', x: undefined }), 'effect=off');
});

test('encode: a class instance is refused, as a value and as the object', assert => {
  assert.throws(() => encodeLine({ x: new Date(0) }), TypeError);
  assert.throws(() => encodeLine(new Map()), TypeError);
  assert.throws(() => encodeLine(null), TypeError);
  assert.throws(() => encodeLine([1]), TypeError);
});

test('decode: a non-string is refused', assert => {
  assert.throws(() => decodeLine(42), TypeError);
  assert.throws(() => decodeLine(undefined), TypeError);
});

// ---- toWire and fromWire ----

test('toWire: the doc examples', assert => {
  assert.equal(
    toWire({ seq: 1042, filter: { tags: ['odd'] }, values: { effect: 'flame', color: '#FF3300', fade: 200 } }),
    'seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200');
  assert.equal(
    toWire({ seq: 1043, filter: { type: 'strip', tags: ['over', 'odd'] }, values: { effect: 'throb', speed: 0.6 } }),
    'seq=1043&toType=strip&toTags=odd,over&effect=throb&speed=0.6');
  assert.equal(toWire({ seq: 1044, values: { effect: 'off' } }), 'seq=1044&effect=off');
  assert.equal(
    toWire({ seq: 1045, filter: { name: 'vault-lock' }, values: { locked: false }, ack: true }),
    'seq=1045&toName=vault-lock&ack=1&locked=0');
});

test('toWire: tags are sorted and de-duplicated', assert => {
  assert.equal(toWire({ seq: 1, filter: { tags: ['over', 'odd', 'over'] }, values: { e: 1 } }), 'seq=1&toTags=odd,over&e=1');
});

test('toWire: a one-tag filter is a single value', assert => {
  assert.equal(toWire({ seq: 1, filter: { tags: ['odd'] }, values: { e: 1 } }), 'seq=1&toTags=odd&e=1');
});

test('toWire: bad filters are refused', assert => {
  assert.throws(() => toWire({ seq: 1, filter: { tags: 'over,odd' }, values: { e: 1 } }), TypeError, 'tags as a string');
  assert.throws(() => toWire({ seq: 1, filter: { tags: [] }, values: { e: 1 } }), TypeError, 'empty tags');
  assert.throws(() => toWire({ seq: 1, filter: { room: 'x' }, values: { e: 1 } }), TypeError, 'unknown field');
  assert.throws(() => toWire({ seq: 1, filter: { name: 'a b' }, values: { e: 1 } }), TypeError, 'bad name');
  assert.throws(() => toWire({ seq: 1, filter: { tags: ['a,b'] }, values: { e: 1 } }), TypeError, 'comma in a tag');
});

test('toWire: reserved keys are refused in values', assert => {
  for (const key of RESERVED) {
    assert.throws(() => toWire({ seq: 1, values: { [key]: 5 } }), TypeError, key);
  }
});

test('toWire: seq is required', assert => {
  assert.throws(() => toWire({ values: { effect: 'off' } }), TypeError);
});

test('fromWire: a state comes back in toWire\'s shape', assert => {
  assert.deepEqual(fromWire('seq=1043&toType=strip&toTags=odd,over&effect=throb&speed=0.6'), {
    seq: 1043,
    filter: { type: 'strip', tags: ['odd', 'over'] },
    values: { effect: 'throb', speed: 0.6 },
  });
});

test('fromWire: one tag still comes back as a list', assert => {
  assert.deepEqual(fromWire('seq=1&toTags=odd&effect=off').filter, { tags: ['odd'] });
});

test('fromWire: no filter means an empty one', assert => {
  assert.deepEqual(fromWire('seq=1044&effect=off'), { seq: 1044, filter: {}, values: { effect: 'off' } });
});

test('fromWire: device lines', assert => {
  assert.deepEqual(fromWire('ack=1045&name=vault-lock'), { ack: 1045, filter: {}, values: { name: 'vault-lock' } });
  assert.deepEqual(fromWire('evt=solved&es=3071&tries=4'), { evt: 'solved', es: 3071, filter: {}, values: { tries: 4 } });
  assert.deepEqual(fromWire('rep=1&battery=40&drawer=open'), { rep: 1, filter: {}, values: { battery: 40, drawer: 'open' } });
  assert.deepEqual(fromWire('got=3071'), { got: 3071, filter: {}, values: {} });
});

test('toWire and fromWire round trip', assert => {
  const message = { seq: 7, filter: { name: 'over-03', type: 'strip', tags: ['odd'] }, values: { effect: 'stripes', starts: ['0%', '50%'] } };
  assert.deepEqual(fromWire(toWire(message)), message);
});

// ---- Round trips and fuzzing ----

/**
 * What decodeLine(encodeLine(flat)) should give, worked out independently of
 * wire.mjs from the rules in docs/WIREFORMAT.md.
 *
 * @param {Object<string, *>} flat
 * @returns {Object<string, *>}
 */
function normalize (flat) {
  const out = {};
  for (const [key, value] of Object.entries(flat)) {
    if (value === null || value === undefined) continue;
    const one = NAME_KEYS.includes(key) ? String : normalizeItem;   // names are kept exactly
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
  if (/^#[0-9a-f]{6}$/i.test(text)) text = text.slice(1).toLowerCase();   // a color; may then read as a number
  else if (/^\d+k$/i.test(text)) return `${Number(text.slice(0, -1))}k`;
  else if (/%$/.test(text)) return `${Number(Number(text.slice(0, -1)).toFixed(2))}%`;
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
    const flat = randomFlat(random);
    let line;
    try {
      line = encodeLine(flat);
    } catch (error) {
      if (!(error instanceof TypeError) && !(error instanceof RangeError)) {
        assert.fail(`seed ${seed}, case ${i}`, `threw ${error?.constructor?.name}: ${error.message}`);
      }
      continue;
    }
    encoded++;
    if (line.length > MAX_LINE || !/^[A-Za-z0-9._\-=&,%]+$/.test(line)) {
      assert.fail(`seed ${seed}, case ${i}`, `bad line ${line}`);
      continue;
    }
    const decoded = decodeLine(line);
    if (encodeLine(decoded) !== line) assert.fail(`seed ${seed}, case ${i}`, `encode(decode(line)) changed ${line}`);
    assert.deepEqual(decoded, normalize(flat), `seed ${seed}, case ${i}, line ${line}`);
  }
  assert.ok(encoded > cases / 10, `seed ${seed}: only ${encoded} of ${cases} cases encoded; the generator needs more valid values`);
}

test('fuzz: 5,000 cases, fixed seed', assert => {
  fuzz(assert, 20261127, 5000);
});

test('fuzz: 2,000 cases, a new seed each run', assert => {
  const seed = Date.now() % 1000000007;
  fuzz(assert, seed, 2000);
  if (assert.failures.length) assert.fail('', `to reproduce, run fuzz with seed ${seed}`);
});
