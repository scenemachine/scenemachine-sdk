/**
 * hub.test.mjs: the hub protocol (js/internal/Hub.mjs), on its own.
 *
 * These tests hand the Hub a pretend link that just records the lines it's
 * given, and feed it the hub's answers by hand with hub.handleLine(), so
 * every step is exact: which request went out, when, and in what order.
 */

import { test } from './runner.mjs';
import { Hub, ANSWER_MS, PROBE_MS, PROBE_EVERY_MS, MISSED_LIMIT } from
  '../internal/Hub.mjs';
import { FakeClock } from './fakes/FakeClock.mjs';

const REPORT = {
  ev: 'hub', kind: 'hub', protocol: 1, firmware: '0.1.0', chip: 'esp32c3',
  usb: 'jtag', mac: '02:00:00:00:00:AA', channel: 1, queue: 8, radio: true,
  dropped: 0, uptime: 60000,
};


/**
 * A Hub with a recording link, already past its probe.
 *
 * @param {object} [report] fields to change in the report it gets
 * @returns {Promise<object>} { hub, link, clock, changes, troubles, answer }
 */
async function connectedHub (report = {}) {
  const clock = new FakeClock();
  const changes = [];
  const troubles = [];
  const hub = new Hub({
    clock,
    onChange: restarted => changes.push(restarted),
    onTrouble: code => troubles.push(code),
  });
  const link = { lines: [], writeLine: async line => link.lines.push(line) };
  const attached = hub.attach(link);
  hub.handleLine(JSON.stringify({ ...REPORT, ...report, id: 1 }));
  await attached;
  link.lines.length = 0;
  // Answers the request with this id.
  const answer = (id, fields = { ev: 'sent' }) =>
    hub.handleLine(JSON.stringify({ ...fields, id }));
  return { hub, link, clock, changes, troubles, answer };
}


// The id in a request line.
function idOf (line) {
  return Number(/ id=(\d+) /.exec(line)[1]);
}


test('Hub: the probe asks hub status, and connects on the answer',
  async assert => {
    const clock = new FakeClock();
    const hub = new Hub({ clock });
    const lines = [];
    const attached = hub.attach({ writeLine: async l => lines.push(l) });
    assert.deepEqual(lines, ['hub id=1 status']);
    assert.equal(hub.connected, false, 'not until it answers');
    hub.handleLine(JSON.stringify({ ...REPORT, id: 1 }));
    const report = await attached;
    assert.equal(hub.connected, true);
    assert.equal(report.chip, 'esp32c3');
    assert.equal(report.id, undefined, 'the id is not part of the report');
    assert.equal(clock.pending, 0, 'no timers left behind');
  });

test('Hub: lines before the probe\'s answer are ignored as old news',
  async assert => {
    const clock = new FakeClock();
    const hub = new Hub({ clock });
    const heard = [];
    hub.espnow.on('message', event => heard.push(event));
    const attached = hub.attach({ writeLine: async () => {} });
    hub.handleLine('&test=full"}');   // cut short when the port opened
    hub.handleLine(JSON.stringify({
      ev: 'espnow', from: '02:00:00:00:00:01', rssi: -50,
      message: 'evt=solved&es=1',
    }));
    hub.handleLine(JSON.stringify({ ...REPORT, uptime: 50 }));   // boot
    hub.handleLine(JSON.stringify({ ...REPORT, id: 1 }));
    await attached;
    assert.deepEqual(heard, [], 'the old event never reached a plugin');
    assert.equal(hub.report.uptime, 60000, 'the report is the fresh one');
  });

test('Hub: the probe asks again, then gives up: not-a-hub',
  async assert => {
    const clock = new FakeClock();
    const hub = new Hub({ clock });
    const lines = [];
    const attached = hub.attach({ writeLine: async l => lines.push(l) });
    hub.handleLine('{"ev":"error","error":"unknown command"}');
    const failed = assert.rejects(attached, Error);
    await clock.advance(PROBE_MS);
    const error = await failed;
    assert.equal(error?.code, 'not-a-hub');
    assert.equal(lines.length, PROBE_MS / PROBE_EVERY_MS,
      'asked every 500 ms');
    assert.equal(hub.connected, false);
    assert.equal(clock.pending, 0);
  });

test('Hub: losing the link during the probe fails it at once',
  async assert => {
    const clock = new FakeClock();
    const hub = new Hub({ clock });
    const attached = hub.attach({ writeLine: async () => {} });
    const failed = assert.rejects(attached, Error);
    hub.detach();
    assert.equal((await failed)?.code, 'not-a-hub');
  });

test('Hub: a broadcast goes out with an id and resolves on "sent"',
  async assert => {
    const { hub, link, answer } = await connectedHub();
    let done = false;
    const sent = hub.espnow.broadcast('seq=5&effect=flame')
      .then(() => { done = true; });
    assert.deepEqual(link.lines, ['espnow id=2 * seq=5&effect=flame']);
    await Promise.resolve();
    assert.equal(done, false, 'not before its answer');
    answer(2);
    await sent;
    assert.equal(done, true);
  });

test('Hub: a unicast resolves to the radio\'s ack', async assert => {
  const { hub, link, answer } = await connectedHub();
  const yes = hub.espnow.send('02:00:00:00:00:01', 'seq=6&ack=1');
  const no = hub.espnow.send('02:00:00:00:00:02', 'seq=6&ack=1');
  assert.deepEqual(link.lines, [
    'espnow id=2 02:00:00:00:00:01 seq=6&ack=1',
    'espnow id=3 02:00:00:00:00:02 seq=6&ack=1',
  ]);
  answer(3, { ev: 'sent', ok: false });   // answers can come in any order
  answer(2, { ev: 'sent', ok: true });
  assert.equal(await yes, true);
  assert.equal(await no, false);
});

test('Hub: the hub\'s error answer rejects, with what it said',
  async assert => {
    const { hub, answer } = await connectedHub();
    const sent = assert.rejects(hub.espnow.broadcast('x=1'), Error);
    answer(2, { ev: 'error', error: 'queue full' });
    const error = await sent;
    assert.equal(error?.code, 'hub-error');
    assert.equal(error?.hubError, 'queue full');
  });

test('Hub: never more requests unanswered than the hub\'s queue',
  async assert => {
    const { hub, link, answer } = await connectedHub({ queue: 2 });
    const all = [1, 2, 3, 4, 5].map(n => hub.espnow.broadcast(`seq=${n}`));
    assert.equal(link.lines.length, 2, 'two out, three waiting');
    answer(idOf(link.lines[0]));
    await Promise.resolve();
    assert.equal(link.lines.length, 3, 'one answered, one more out');
    assert.deepEqual(link.lines.map(l => l.split(' ').pop()),
      ['seq=1', 'seq=2', 'seq=3'], 'in the order they were asked');
    for (let i = 1; i < 5; i++) {
      answer(idOf(link.lines[i]));
      await Promise.resolve();
    }
    await Promise.all(all);
    assert.equal(link.lines.length, 5);
  });

test('Hub: an answer that never comes fails after 3 s and frees its place',
  async assert => {
    const { hub, link, clock } = await connectedHub({ queue: 1 });
    const first = assert.rejects(hub.espnow.broadcast('seq=1'), Error);
    hub.espnow.broadcast('seq=2').catch(() => {});
    assert.equal(link.lines.length, 1);
    await clock.advance(ANSWER_MS);
    assert.equal((await first)?.code, 'no-answer');
    assert.equal(link.lines.length, 2, 'the next one went out');
  });

test('Hub: several missed answers in a row is trouble', async assert => {
  const { hub, clock, troubles, answer, link } = await connectedHub();
  for (let i = 0; i < MISSED_LIMIT - 1; i++) {
    hub.espnow.broadcast(`seq=${i}`).catch(() => {});
  }
  await clock.advance(ANSWER_MS);
  assert.deepEqual(troubles, [], 'not yet');
  hub.espnow.broadcast('seq=9').catch(() => {});
  answer(idOf(link.lines.at(-1)));   // an answer resets the count
  hub.espnow.broadcast('seq=10').catch(() => {});
  await clock.advance(ANSWER_MS);
  assert.deepEqual(troubles, [], 'the count started over');
  for (let i = 0; i < MISSED_LIMIT; i++) {
    hub.espnow.broadcast(`seq=${20 + i}`).catch(() => {});
  }
  await clock.advance(ANSWER_MS);
  assert.deepEqual(troubles, ['no-answer']);
});

test('Hub: messages from devices reach the pipe\'s listeners', async assert => {
  const { hub } = await connectedHub();
  const heard = [];
  hub.espnow.on('message', event => heard.push(event));
  hub.handleLine(JSON.stringify({
    ev: 'espnow', from: '02:00:00:00:00:01', rssi: -71, auth: 'ok',
    message: 'ack=1043&name=vault-lock',
  }));
  hub.handleLine(JSON.stringify({
    ev: 'espnow', from: '02:00:00:00:00:02', rssi: -60,
    message: 'rep=1&on=1',
  }));
  assert.deepEqual(heard, [{
    from: '02:00:00:00:00:01', rssi: -71, message: 'ack=1043&name=vault-lock',
    auth: 'ok',
  }, {
    from: '02:00:00:00:00:02', rssi: -60, message: 'rep=1&on=1',
    auth: 'none',
  }], 'no auth from an older hub reads as none');
});

test('Hub: junk and half lines are ignored', async assert => {
  const { hub } = await connectedHub();
  for (const line of ['', 'garbage', '{"ev":', 'null', '42', '"text"']) {
    hub.handleLine(line);
  }
  assert.equal(hub.connected, true);
});

test('Hub: a report with a lower uptime means the hub restarted',
  async assert => {
    const { hub, changes } = await connectedHub();
    const pending = assert.rejects(hub.espnow.broadcast('seq=1'), Error);
    hub.handleLine(JSON.stringify({ ...REPORT, uptime: 61000 }));
    assert.deepEqual(changes, [], 'just time passing: no change');
    hub.handleLine(JSON.stringify({ ...REPORT, uptime: 50 }));
    assert.deepEqual(changes, [true], 'restarted');
    assert.equal((await pending)?.code, 'lost',
      'its answer will never come');
  });

test('Hub: a report that says something new is a change', async assert => {
  const { hub, changes } = await connectedHub();
  hub.handleLine(JSON.stringify({ ...REPORT, uptime: 70000, queue: 4 }));
  assert.deepEqual(changes, [false]);
  assert.equal(hub.report.queue, 4);
});

test('Hub: after detach, everything waiting fails with "lost"',
  async assert => {
    const { hub } = await connectedHub({ queue: 1 });
    const out = assert.rejects(hub.espnow.broadcast('seq=1'), Error);
    const queued = assert.rejects(hub.espnow.broadcast('seq=2'), Error);
    hub.detach();
    assert.equal((await out)?.code, 'lost');
    assert.equal((await queued)?.code, 'lost');
    assert.equal(hub.connected, false);
    assert.equal(hub.report, null);
    const later = await assert.rejects(hub.espnow.send('x', 'y'), Error);
    assert.equal(later?.code, 'lost', 'and so does anything new');
  });
