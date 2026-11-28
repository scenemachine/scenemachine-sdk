/**
 * plugin.test.mjs: tests for js/plugins/SceneMachinePlugin.mjs, the plugin
 * for Scene Machine's own devices, through a room with a fake hub.
 *
 * - Confirmed states: setConfirmed() sends to each device's MAC asking for an
 *   ack (a "got it"), resends every 250 ms, and names any device that never
 *   answers.
 * - Devices talking back: an event ("something happened") is answered with
 *   got= and reaches the page exactly once, however often the device resends
 *   it; a report ("how things are now") updates the device's record.
 */

import { test } from './runner.mjs';
import { fromMessage } from '../internal/message.mjs';
import { makeRoom, STRIP_1, STRIP_2, LOCK } from './helpers.mjs';


/**
 * Makes the fake hub answer confirmed sends the way a device would, for the
 * MACs listed, from the given attempt on.
 *
 * @param {import('./fakes/FakeHub.mjs').FakeHub} hub
 * @param {Object<string, number>} answerFrom mac -> the attempt to answer
 *   on (1 = the first)
 */
function answerAcks (hub, answerFrom) {
  const attempts = {};
  hub.onSend(({ to, message }) => {
    if (to === '*' || !message.includes('&ack=1')) return;
    attempts[to] = (attempts[to] ?? 0) + 1;
    if (answerFrom[to] !== undefined && attempts[to] >= answerFrom[to]) {
      hub.deviceSays(to, `ack=${fromMessage(message).seq}&name=x`);
    }
  });
  return attempts;
}

// ---- setConfirmed() ----

test('confirm: every device acks', async assert => {
  const { room, hub, clock } = makeRoom({ refreshMs: 0 });
  answerAcks(hub, { [STRIP_1]: 1, [STRIP_2]: 1 });
  const done = room.setConfirmed({ type: 'strip' }, { effect: 'solid' });
  await clock.advance(10);
  assert.deepEqual(await done, { confirmed: ['over-01', 'over-02'] });
});

test('confirm: each device gets its own message, by name, with ack=1',
  async assert => {
    const { room, hub, clock } = makeRoom({ refreshMs: 0 });
    answerAcks(hub, { [LOCK]: 1 });
    const done = room.setConfirmed({ name: 'vault-lock' }, { locked: false });
    await clock.advance(10);
    await done;
    const sent = hub.sent[0];
    assert.equal(sent.to, LOCK);
    assert.equal(sent.message.replace(/^seq=\d+/, 'seq=N'),
      'seq=N&toName=vault-lock&ack=1&locked=0');
  });

test('confirm: a silent device is named in err.missing', async assert => {
  const { room, hub, clock } = makeRoom({ refreshMs: 0 });
  const attempts = answerAcks(hub, { [STRIP_1]: 1 });
  const done = room.setConfirmed({ type: 'strip' }, { effect: 'solid' });
  const caught = done.catch(error => error);
  await clock.advance(2100);
  const error = await caught;
  assert.deepEqual(error?.missing, ['over-02']);
  assert.equal(attempts[STRIP_2], 8, 'resent every 250 ms for 2 s');
});

test('confirm: a late ack after resends still counts', async assert => {
  const { room, hub, clock } = makeRoom({ refreshMs: 0 });
  const attempts = answerAcks(hub, { [LOCK]: 3 });
  const done = room.setConfirmed({ name: 'vault-lock' }, { locked: false });
  await clock.advance(1000);
  assert.deepEqual(await done, { confirmed: ['vault-lock'] });
  assert.equal(attempts[LOCK], 3);
});

test('confirm: a custom timeout', async assert => {
  const { room, hub, clock } = makeRoom({ refreshMs: 0 });
  const attempts = answerAcks(hub, {});
  const caught = room.setConfirmed({ name: 'vault-lock' }, { locked: false },
    { timeoutMs: 500 }).catch(error => error);
  await clock.advance(600);
  assert.deepEqual((await caught)?.missing, ['vault-lock']);
  assert.equal(attempts[LOCK], 2);
});

test('confirm: no matching devices rejects at once', async assert => {
  const { room } = makeRoom({ refreshMs: 0 });
  const error = await assert.rejects(
    room.setConfirmed({ name: 'nobody' }, { on: true }), Error);
  assert.deepEqual(error?.missing, []);
});

test('confirm: the state is then kept fresh like any other', async assert => {
  const { room, hub, clock } = makeRoom();
  answerAcks(hub, { [LOCK]: 1 });
  const done = room.setConfirmed({ name: 'vault-lock' }, { locked: false });
  await clock.advance(10);
  await done;
  hub.sent = [];
  await clock.advance(1000);
  assert.equal(hub.sent.length, 1);
  assert.equal(hub.sent[0].to, '*');
  assert.ok(hub.sent[0].message.endsWith('&toName=vault-lock&locked=0'));
});

// ---- Devices talking back ----

test('event: answered with got=, passed on once despite resends',
  async assert => {
    const { room, hub } = makeRoom({ refreshMs: 0 });
    const events = [];
    room.on('device-event', e => events.push(e));
    for (let i = 0; i < 3; i++) hub.deviceSays(LOCK, 'evt=solved&es=5&tries=3');
    await Promise.resolve();
    assert.equal(events.length, 1);
    assert.equal(events[0].device.name, 'vault-lock');
    assert.equal(events[0].event, 'solved');
    assert.deepEqual(events[0].values, { tries: 3 });
    const got = { to: LOCK, message: 'got=5' };
    assert.deepEqual(hub.sent, [got, got, got]);
  });

test('event: a new es number is a new event', assert => {
  const { room, hub } = makeRoom({ refreshMs: 0 });
  const events = [];
  room.on('device-event', e => events.push(e.event));
  hub.deviceSays(LOCK, 'evt=pressed&es=1');
  hub.deviceSays(LOCK, 'evt=pressed&es=2');
  hub.deviceSays(STRIP_1, 'evt=pressed&es=1');   // another device's own count
  assert.deepEqual(events, ['pressed', 'pressed', 'pressed']);
});

test('event: one without an es number is an error', assert => {
  const { room, hub, errors } = makeRoom({ refreshMs: 0 });
  const events = [];
  room.on('device-event', e => events.push(e));
  hub.deviceSays(LOCK, 'evt=solved');
  assert.equal(events.length, 0);
  assert.equal(errors.length, 1);
});

test('report: replaces device.reported and fires device-changed', assert => {
  const { room, hub } = makeRoom({ refreshMs: 0 });
  const changes = [];
  room.on('device-changed', e => changes.push(e.changes));
  hub.deviceSays(STRIP_1, 'rep=1&battery=40&drawer=open');
  hub.deviceSays(STRIP_1, 'rep=1&battery=39');
  assert.deepEqual(room.device('over-01').reported, { battery: 39 });
  assert.deepEqual(changes.filter(c => c.reported).map(c => c.reported),
    [{ battery: 40, drawer: 'open' }, { battery: 39 }]);
});

test('heard: any message marks a device online, with its signal', assert => {
  const { room, hub, clock } = makeRoom({ refreshMs: 0 });
  hub.deviceSays(STRIP_2, 'rep=1&battery=90', -71);
  const device = room.device('over-02');
  assert.equal(device.online, true);
  assert.equal(device.rssi, -71);
  assert.equal(device.lastSeen, clock.now());
});

test('messages from unknown devices are ignored entirely', assert => {
  const { room, hub, errors } = makeRoom({ refreshMs: 0 });
  const events = [];
  room.on('device-event', e => events.push(e));
  room.on('device-changed', e => events.push(e));
  hub.deviceSays('02:ff:ff:ff:ff:ff', 'evt=solved&es=1');
  hub.deviceSays('02:ff:ff:ff:ff:ff', 'not a message at all');
  assert.equal(events.length, 0);
  assert.equal(hub.sent.length, 0, 'no got= to a stranger');
  assert.equal(errors.length, 0);
});

test('a malformed message from a known device is an error', assert => {
  const { room, hub, errors } = makeRoom({ refreshMs: 0 });
  hub.deviceSays(LOCK, 'evt=solved&&');
  assert.equal(errors.length, 1);
  assert.ok(errors[0].context.includes(LOCK));
  assert.equal(room.device('vault-lock').online, false);
});
