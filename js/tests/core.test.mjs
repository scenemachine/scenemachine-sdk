/**
 * core.test.mjs: tests for the small pieces under the SDK's core: the event
 * emitter (js/Emitter.mjs), sequence numbers (js/internal/seq.mjs) and the
 * device registry with its filters (js/internal/Registry.mjs).
 */

import { test } from './runner.mjs';
import { Emitter } from '../Emitter.mjs';
import { nextSeq, SEQ_EPOCH } from '../internal/seq.mjs';
import { Registry } from '../internal/Registry.mjs';
import { DEVICES } from './helpers.mjs';

// ---- Emitter ----

test('emitter: on, emit, off', assert => {
  const events = new Emitter();
  const heard = [];
  const fn = payload => heard.push(payload.n);
  events.on('ping', fn);
  events.emit('ping', { n: 1 });
  events.off('ping', fn);
  events.emit('ping', { n: 2 });
  assert.deepEqual(heard, [1]);
});

test('emitter: a throwing listener doesn\'t stop the others', assert => {
  const events = new Emitter();
  const heard = [];
  const errors = [];
  events.on('error', e => errors.push(e.context));
  events.on('ping', () => { throw new Error('boom'); });
  events.on('ping', () => heard.push('second'));
  events.emit('ping', {});
  assert.deepEqual(heard, ['second']);
  assert.deepEqual(errors, ['a "ping" listener']);
});

test('emitter: an error with no listener goes to console.error', assert => {
  const events = new Emitter();
  const logged = [];
  const original = console.error;
  console.error = e => logged.push(e);
  try {
    events.emit('error', { error: new Error('lost?') });
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0].message, 'lost?');
});

test('emitter: on() needs a function', assert => {
  assert.throws(() => new Emitter().on('ping', 'nope'), TypeError);
});

// ---- Sequence numbers ----

test('seq: tenths of a second since 2026', assert => {
  assert.equal(nextSeq(SEQ_EPOCH), 0);
  assert.equal(nextSeq(SEQ_EPOCH + 1000), 10);
  assert.equal(nextSeq(SEQ_EPOCH + 1099), 10);
});

test('seq: a burst keeps rising', assert => {
  const now = SEQ_EPOCH + 5000;
  let last;
  const seen = [];
  for (let i = 0; i < 25; i++) {
    last = nextSeq(now, last);
    seen.push(last);
  }
  assert.equal(seen[0], 50);
  assert.equal(seen[24], 74);
});

test('seq: after a "reload" it is higher than before', assert => {
  const start = SEQ_EPOCH + 1000000;
  let last;
  for (let i = 0; i < 40; i++) last = nextSeq(start, last);   // 4 s ahead
  const afterReload = nextSeq(start + 5000);                 // no memory
  assert.ok(afterReload > last, `${afterReload} > ${last}`);
});

test('seq: before 2026 starts at 0', assert => {
  assert.equal(nextSeq(SEQ_EPOCH - 5000), 0);
});

test('seq: past 32 bits is fine; it runs out only near 10^12', assert => {
  const tenths = 4294967296;   // where 32 bits would have stopped, ~2039
  assert.equal(nextSeq(SEQ_EPOCH + tenths * 100), tenths);
  assert.equal(nextSeq(SEQ_EPOCH + 999999999999 * 100), 999999999999);
  assert.throws(() => nextSeq(SEQ_EPOCH + 1e12 * 100), RangeError);
});

// ---- Registry and filters ----


/**
 * A registry holding the test devices.
 *
 * @returns {Registry}
 */
function registry () {
  const r = new Registry();
  r.load(DEVICES.map(d => structuredClone(d)));
  return r;
}


/**
 * The names a filter picks.
 *
 * @param {object} filter
 * @returns {string[]}
 */
function names (filter) {
  return registry().match(filter).map(d => d.name);
}

test('filter: {} picks every device', assert => {
  assert.deepEqual(names({}), ['over-01', 'over-02', 'vault-lock']);
});

test('filter: by type, by name, by one tag', assert => {
  assert.deepEqual(names({ type: 'strip' }), ['over-01', 'over-02']);
  assert.deepEqual(names({ name: 'vault-lock' }), ['vault-lock']);
  assert.deepEqual(names({ tags: ['odd'] }), ['over-01']);
});

test('filter: several tags must all match', assert => {
  assert.deepEqual(names({ tags: ['over', 'even'] }), ['over-02']);
  assert.deepEqual(names({ tags: ['odd', 'even'] }), []);
});

test('filter: fields combine with AND', assert => {
  assert.deepEqual(names({ type: 'strip', tags: ['odd'] }), ['over-01']);
  assert.deepEqual(names({ type: 'lock', tags: ['odd'] }), []);
});

test('filter: an unknown name picks nothing', assert => {
  assert.deepEqual(names({ name: 'nobody' }), []);
});

test('registry: records need id, plugin and name; names are unique', assert => {
  const r = new Registry();
  assert.throws(() => r.load([{ id: 'a', plugin: 'x' }]), TypeError);
  assert.throws(() => r.load('nope'), TypeError);
  assert.throws(() => r.load([
    { id: 'a', plugin: 'x', name: 'same' },
    { id: 'b', plugin: 'x', name: 'same' },
  ]), TypeError);
});

test('registry: records start offline, with empty live fields', assert => {
  const device = registry().byName('over-01');
  assert.equal(device.online, false);
  assert.equal(device.rssi, null);
  assert.deepEqual(device.reported, {});
});

test('registry: records handed out are copies', assert => {
  const r = registry();
  r.byName('over-01').tags.push('changed');
  r.list()[0].name = 'changed';
  assert.deepEqual(r.byName('over-01').tags, ['over', 'odd']);
  assert.equal(r.list()[0].name, 'over-01');
});

test('registry: saved() gives only what a page stores', assert => {
  const saved = registry().saved()[0];
  assert.deepEqual(Object.keys(saved),
    ['id', 'plugin', 'name', 'type', 'tags', 'nickname', 'settings',
      'data']);
});

test('registry: latest states group by seq, replaced per device', assert => {
  const r = registry();
  const strips = r.match({ type: 'strip' }).map(d => d.id);
  r.setLatest(strips, { seq: 1, filter: { type: 'strip' }, values: {} });
  r.setLatest([strips[0]], { seq: 2, filter: { name: 'over-01' }, values: {} });
  const groups = r.latestGroups()
    .map(g => [g.state.seq, g.devices.map(d => d.name)])
    .sort((a, b) => a[0] - b[0]);
  assert.deepEqual(groups, [[1, ['over-02']], [2, ['over-01']]]);
});
