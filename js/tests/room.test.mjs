/**
 * room.test.mjs: tests for js/internal/Room.mjs, the SDK's core, and the
 * public SceneMachine class in front of it.
 *
 * Each test builds a room with a fake hub and fake clock (helpers.mjs),
 * calls set(), moves the clock, and checks exactly which messages went out:
 * - set() sends one broadcast, with the filter in it;
 * - a later set() replaces a device's state (replace semantics);
 * - the refresh re-sends each device's latest state, same seq, no fade;
 * - errors while sending become "error" events, and nothing stops.
 */

import { test } from './runner.mjs';
import { fromMessage } from '../internal/message.mjs';
import { nextSeq } from '../internal/seq.mjs';
import { Room } from '../internal/Room.mjs';
import { SceneMachine } from '../SceneMachine.mjs';
import { SceneMachinePlugin } from '../plugins/SceneMachinePlugin.mjs';
import { FakeClock } from './fakes/FakeClock.mjs';
import { FakeHub } from './fakes/FakeHub.mjs';
import { makeRoom, DEVICES } from './helpers.mjs';

// ---- set() ----

test('set: one broadcast, with the filter and fade', async assert => {
  const { room, hub, clock } = makeRoom();
  const seq = nextSeq(clock.now());
  room.set({ tags: ['odd'] }, { effect: 'flame', fade: 200 });
  await clock.advance(0);
  assert.deepEqual(hub.sent, [
    { to: '*', message: `seq=${seq}&toTags=odd&effect=flame&fade=200` },
  ]);
});

test('set: a bad value throws before anything is sent', assert => {
  const { room, hub } = makeRoom();
  assert.throws(() => room.set({}, { x: 'a b' }), TypeError);
  assert.throws(() => room.set({ tags: 'odd' }, { effect: 'off' }), TypeError);
  assert.throws(() => room.set({}, { seq: 5 }), TypeError);
  assert.equal(hub.sent.length, 0);
});

test('set: a filter matching no devices sends nothing', async assert => {
  const { room, hub, clock, errors } = makeRoom();
  room.set({ name: 'nobody' }, { effect: 'off' });
  await clock.advance(1000);
  assert.equal(hub.sent.length, 0);
  assert.equal(errors.length, 0);
});

test('set: each call gets a higher seq', async assert => {
  const { room, hub, clock } = makeRoom({ refreshMs: 0 });
  for (let i = 0; i < 5; i++) room.set({}, { effect: 'off' });
  await clock.advance(0);
  const seqs = hub.messages.map(message => fromMessage(message).seq);
  assert.equal(seqs.length, 5);
  assert.ok(seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1));
});

test('set: before a hub connects, the refresh delivers it', async assert => {
  const { room, hub, clock } = makeRoom({ hub: false });
  room.set({ type: 'lock' }, { locked: false, fade: 500 });
  await clock.advance(1000);
  assert.equal(hub.sent.length, 0);
  room.attachHub(hub);
  await clock.advance(1000);
  assert.equal(hub.messages.length, 1);
  assert.deepEqual(fromMessage(hub.messages[0]).values, { locked: 0 },
    'no fade');
});

// ---- The refresh ----

test('refresh: the same message again, same seq, without fade',
  async assert => {
    const { room, hub, clock } = makeRoom();
    const seq = nextSeq(clock.now());
    room.set({ type: 'strip' }, { effect: 'flame', fade: 200 });
    await clock.advance(3000);
    assert.deepEqual(hub.messages, [
      `seq=${seq}&toType=strip&effect=flame&fade=200`,
      `seq=${seq}&toType=strip&effect=flame`,
      `seq=${seq}&toType=strip&effect=flame`,
      `seq=${seq}&toType=strip&effect=flame`,
    ]);
  });

test('refresh: a later set() replaces a device\'s state', async assert => {
  const { room, hub, clock } = makeRoom();
  room.set({ type: 'strip' }, { effect: 'flame' });
  room.set({ name: 'over-01' }, { effect: 'solid', color: '#ff0000' });
  await clock.advance(0);
  const [first, second] = hub.messages.map(fromMessage);
  hub.sent = [];
  await clock.advance(1000);
  const refreshed = hub.messages.map(fromMessage)
    .map(m => [m.seq, m.filter, m.values])
    .sort((a, b) => a[0] - b[0]);
  assert.deepEqual(refreshed, [
    [first.seq, { type: 'strip' }, { effect: 'flame' }],
    [second.seq, { name: 'over-01' }, { color: 'ff0000', effect: 'solid' }],
  ]);
});

test('refresh: plugins with refresh = false are skipped', async assert => {
  const calls = [];
  class QuietPlugin {
    static id = 'quiet';
    static refresh = false;
    async apply (hub, devices, values) { calls.push(values); }
  }
  const { room, clock } = makeRoom({ plugins: [new QuietPlugin()] });
  room.loadDevices([{ id: 'q1', plugin: 'quiet', name: 'fog' }]);
  room.set({ name: 'fog' }, { on: true });
  await clock.advance(3000);
  assert.deepEqual(calls, [{ on: true }]);
});

test('refresh: send errors become "error" events; it keeps going',
  async assert => {
    const { room, hub, clock, errors } = makeRoom();
    hub.failing = true;
    room.set({}, { effect: 'off' });
    await clock.advance(2000);
    assert.equal(errors.length, 3, 'the set and two refreshes');
    assert.ok(/plugin/.test(errors[0].context));
    hub.failing = false;
    await clock.advance(1000);
    assert.equal(hub.messages.length, 1);
  });

test('refresh: stop() ends the loop', async assert => {
  const { room, clock } = makeRoom();
  assert.equal(clock.pending, 1);
  room.stop();
  assert.equal(clock.pending, 0);
});

test('refresh: refreshMs 0 means no loop at all', assert => {
  const { clock } = makeRoom({ refreshMs: 0 });
  assert.equal(clock.pending, 0);
});

test('refresh: devices removed by loadDevices drop out', async assert => {
  const { room, hub, clock } = makeRoom();
  room.set({ name: 'vault-lock' }, { locked: true });
  await clock.advance(0);
  room.loadDevices(DEVICES.filter(d => d.name !== 'vault-lock'));
  hub.sent = [];
  await clock.advance(1000);
  assert.equal(hub.sent.length, 0);
});

// ---- The device list, sleep, plugins ----

test('devices and device(): copies of the records', assert => {
  const { room } = makeRoom();
  assert.deepEqual(room.devices.map(d => d.name),
    ['over-01', 'over-02', 'vault-lock']);
  const lock = room.device('vault-lock');
  lock.name = 'changed';
  assert.equal(room.device('vault-lock').name, 'vault-lock');
  assert.equal(room.device('nobody'), undefined);
});

test('sleep: waits on the clock', async assert => {
  const { room, clock } = makeRoom({ refreshMs: 0 });
  let done = false;
  room.sleep(500).then(() => { done = true; });
  await clock.advance(499);
  assert.equal(done, false);
  await clock.advance(1);
  assert.equal(done, true);
});

test('plugins: each needs a unique static id', assert => {
  const clock = new FakeClock();
  assert.throws(() => new Room({ clock, plugins: [{}] }), TypeError);
  assert.throws(() => new Room({
    clock, plugins: [new SceneMachinePlugin(), new SceneMachinePlugin()],
  }), TypeError);
  assert.throws(() => new Room({ hub: new FakeHub() }), TypeError, 'clock');
});

test('a whole sequence: three steps, then the refresh', async assert => {
  const { room, hub, clock } = makeRoom();
  room.set({ type: 'strip' }, { effect: 'solid', color: '#ffffff', fade: 200 });
  await clock.advance(400);
  room.set({ type: 'strip' },
    { effect: 'solid', color: '#200030', fade: 1000 });
  await clock.advance(1800);
  room.set({ tags: ['over'] }, { effect: 'flame' });
  await clock.advance(0);   // let that send go out
  hub.sent = [];
  await clock.advance(1000);
  const values = hub.messages.map(message => fromMessage(message).values);
  assert.deepEqual(values, [{ effect: 'flame' }], 'only the newest is kept');
});

// ---- SceneMachine, the public class ----

test('SceneMachine: forwards to its room', async assert => {
  const sm = new SceneMachine({ refreshMs: 0 });
  sm.loadDevices(DEVICES.map(d => structuredClone(d)));
  assert.equal(sm.devices.length, 3);
  assert.equal(sm.device('over-01').type, 'strip');
  sm.set({ type: 'strip' }, { effect: 'flame' });   // no hub yet: kept
  const heard = [];
  const fn = e => heard.push(e);
  sm.on('error', fn);
  sm.off('error', fn);
  assert.equal(sm.connected, false);
  assert.equal(sm.hub, null);
  await assert.rejects(sm.setConfirmed({ name: 'over-01' }, { on: true }),
    Error, 'no hub');
  await sm.sleep(1);
  assert.deepEqual(heard, []);
});

test('SceneMachine: our plugin is always included', assert => {
  assert.throws(
    () => new SceneMachine({
      refreshMs: 0, plugins: [new SceneMachinePlugin()],
    }),
    TypeError, 'passing it again is a duplicate');
});

test('SceneMachine: later milestones say so', async assert => {
  const sm = new SceneMachine({ refreshMs: 0 });
  for (const method of ['discover', 'addDevice', 'checkFirmware']) {
    const error = await assert.rejects(sm[method](), Error, method);
    assert.ok(/milestone \d/.test(error?.message), error?.message);
  }
});
