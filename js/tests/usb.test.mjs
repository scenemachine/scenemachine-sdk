/**
 * usb.test.mjs: finding the hub and staying connected (UsbLink,
 * SerialLink and Hub together), against a pretend navigator.serial.
 *
 * Each test plugs pretend boards into a FakeSerial (js/tests/fakes/
 * FakeSerial.mjs, which copies what Chrome was seen to do) and checks what
 * the SDK makes of it: which port it settles on, what problem it reports,
 * and whether it finds the hub again after an unplug, a busy tab or a
 * restart.
 */

import { test } from './runner.mjs';
import { Hub, PROBE_MS, ANSWER_MS, MISSED_LIMIT } from '../internal/Hub.mjs';
import { UsbLink, RETRY_MS, choose } from '../internal/UsbLink.mjs';
import { SerialLink } from '../internal/SerialLink.mjs';
import { Room } from '../internal/Room.mjs';
import { SceneMachine } from '../SceneMachine.mjs';
import { SceneMachinePlugin } from '../plugins/SceneMachinePlugin.mjs';
import { FakeClock } from './fakes/FakeClock.mjs';
import {
  FakeSerial, makeHub, makeListener, makeSilent, makeJunk,
} from './fakes/FakeSerial.mjs';

const STRIP = '02:00:00:00:00:01';


/**
 * A UsbLink with a real Hub on a FakeSerial and a FakeClock.
 *
 * @param {object} [options]
 * @param {object|null} [options.serial] default a new FakeSerial
 * @returns {object} { usb, hub, serial, clock, changes }
 */
function makeUsb ({ serial = new FakeSerial() } = {}) {
  const clock = new FakeClock();
  const changes = [];
  let usb = null;
  const hub = new Hub({
    clock, onTrouble: code => usb.trouble(code),
  });
  usb = new UsbLink({
    serial, hub, clock,
    onChange: () => changes.push({
      connected: usb.connected, problem: usb.problem,
    }),
  });
  return { usb, hub, serial, clock, changes };
}


/**
 * Lets streams and promises run, with the clock standing still.
 *
 * @param {FakeClock} clock
 */
async function settle (clock) {
  for (let i = 0; i < 10; i++) await clock.advance(0);
}


test('USB: choose() picks WebSerial only where it exists', assert => {
  assert.equal(choose({ serial: {} }), 'webserial');
  assert.equal(choose({ usb: {} }), null, 'WebUSB waits for milestone 13');
  assert.equal(choose({}), null);
  assert.equal(choose(undefined), null);
});

test('USB: no WebSerial at all is "no-usb"', async assert => {
  const { usb } = makeUsb({ serial: null });
  usb.start();
  assert.equal(usb.problem, 'no-usb');
  const error = await assert.rejects(usb.connect(), Error);
  assert.equal(error?.code, 'no-usb');
});

test('USB: nothing permitted yet is "none", and the page hears so',
  async assert => {
    const { usb, serial, clock, changes } = makeUsb();
    serial.plug(makeHub());   // plugged in, but this page may not use it yet
    usb.start();
    await settle(clock);
    assert.equal(usb.connected, false);
    assert.equal(usb.problem, 'none');
    assert.deepEqual(changes, [{ connected: false, problem: 'none' }]);
  });

test('USB: on start it connects to a permitted hub by itself',
  async assert => {
    const { usb, hub, serial, clock, changes } = makeUsb();
    serial.plug(makeHub({ chip: 'esp32s3' }), { permitted: true });
    usb.start();
    await settle(clock);
    assert.equal(usb.connected, true);
    assert.equal(usb.problem, null);
    assert.equal(hub.report.chip, 'esp32s3');
    assert.deepEqual(changes.at(-1), { connected: true, problem: null });
  });

test('USB: it skips boards that aren\'t hubs, and closes them',
  async assert => {
    const { usb, serial, clock } = makeUsb();
    const boards = [makeListener(), makeSilent(), makeJunk()];
    const others = boards.map(b => serial.plug(b, { permitted: true }));
    const real = makeHub();
    const hubPort = serial.plug(real, { permitted: true });
    usb.start();
    for (let i = 0; i < boards.length; i++) await clock.advance(PROBE_MS);
    await settle(clock);
    assert.equal(usb.connected, true);
    for (const port of others) {
      assert.equal(port.readable, null, 'closed again');
    }
    assert.ok(hubPort.readable, 'the hub stays open');
    assert.equal(boards[0].heardLines[0], 'hub id=1 status',
      'the Listener was asked, and said no');
  });

test('USB: old lines waiting in the hub never reach a plugin',
  async assert => {
    const { usb, hub, serial, clock } = makeUsb();
    const board = makeHub();
    board.backlog = '&test=full"}\n' + JSON.stringify({
      ev: 'espnow', from: STRIP, rssi: -40, message: 'evt=solved&es=1',
    }) + '\n';
    const heard = [];
    hub.espnow.on('message', event => heard.push(event));
    serial.plug(board, { permitted: true });
    usb.start();
    await settle(clock);
    assert.equal(usb.connected, true);
    assert.deepEqual(heard, []);
    board.radio(STRIP, 'evt=solved&es=2');
    await settle(clock);
    assert.deepEqual(heard.map(h => h.message), ['evt=solved&es=2'],
      'new ones do');
  });

test('USB: answers split across chunks still work', async assert => {
  const { usb, hub, serial, clock } = makeUsb();
  const board = makeHub({ splitAnswers: true });
  serial.plug(board, { permitted: true });
  usb.start();
  await settle(clock);
  assert.equal(usb.connected, true);
  const sent = hub.espnow.broadcast('seq=1');
  await settle(clock);
  await sent;
  assert.deepEqual(board.sent, [{ to: '*', message: 'seq=1' }]);
});

test('USB: a hub open in another tab is "busy", and moves over when free',
  async assert => {
    const { usb, serial, clock } = makeUsb();
    const port = serial.plug(makeHub(), { permitted: true });
    port.heldElsewhere = true;
    usb.start();
    await settle(clock);
    assert.equal(usb.connected, false);
    assert.equal(usb.problem, 'busy');
    await clock.advance(RETRY_MS);
    await settle(clock);
    assert.equal(usb.problem, 'busy', 'still held: still busy');
    port.heldElsewhere = false;   // the other tab closed
    await clock.advance(RETRY_MS);
    await settle(clock);
    assert.equal(usb.connected, true);
  });

test('USB: unplugged is "lost"; plugged back in, it reconnects',
  async assert => {
    const { usb, serial, clock, changes } = makeUsb();
    const port = serial.plug(makeHub(), { permitted: true });
    usb.start();
    await settle(clock);
    serial.unplug(port);
    await settle(clock);
    assert.equal(usb.connected, false);
    assert.equal(usb.problem, 'lost');
    assert.deepEqual(changes.at(-1), { connected: false, problem: 'lost' });
    await clock.advance(RETRY_MS * 3);
    assert.equal(usb.problem, 'lost', 'still lost while it\'s unplugged');
    const again = serial.plug(port.board, { permitted: true });
    await settle(clock);
    assert.equal(usb.connected, true, 'reconnected on the new port');
    assert.ok(again.readable);
  });

test('USB: connect() shows the chooser and connects to the hub picked',
  async assert => {
    const { usb, serial, clock } = makeUsb();
    usb.start();
    await settle(clock);
    const port = serial.plug(makeHub());
    serial.willPick(port);
    await usb.connect();
    assert.equal(usb.connected, true);
    assert.equal(port.permitted, true, 'remembered for next time');
  });

test('USB: connect() names each way it can fail', async assert => {
  const { usb, serial, clock } = makeUsb();
  usb.start();
  await settle(clock);

  serial.willPick(null);
  let error = await assert.rejects(usb.connect(), Error);
  assert.equal(error?.code, 'cancelled');

  serial.willPick(serial.plug(makeListener()));
  const notHub = assert.rejects(usb.connect(), Error);
  await settle(clock);
  await clock.advance(PROBE_MS);
  error = await notHub;
  assert.equal(error?.code, 'not-a-hub');
  assert.equal(usb.problem, 'not-a-hub');

  const busy = serial.plug(makeHub());
  busy.heldElsewhere = true;
  serial.willPick(busy);
  error = await assert.rejects(usb.connect(), Error);
  assert.equal(error?.code, 'busy');

  const gone = serial.plug(makeHub());
  serial.unplug(gone);
  serial.willPick(gone);
  gone.permitted = true;
  error = await assert.rejects(usb.connect(), Error);
  assert.ok(['lost', 'cancelled'].includes(error?.code), error?.code);
});

test('USB: a port that died is not mistaken for a busy one',
  async assert => {
    const { usb, serial, clock } = makeUsb();
    const port = serial.plug(makeHub(), { permitted: true });
    usb.start();
    await settle(clock);
    serial.unplug(port);
    await settle(clock);
    // Opening the dead port fails with the same error a busy port gives.
    const error = await assert.rejects(port.open({ baudRate: 115200 }));
    assert.equal(error?.message,
      "Failed to execute 'open' on 'SerialPort': Failed to open serial port.");
    assert.equal(usb.problem, 'lost', 'but the SDK knows it is gone');
  });

test('USB: a dead port still listed is not taken for a busy one',
  async assert => {
    const { usb, serial, clock } = makeUsb();
    const port = serial.plug(makeHub(), { permitted: true });
    usb.start();
    await settle(clock);
    serial.unplug(port, { stillListed: true });
    await settle(clock);
    serial.plug(makeListener(), { permitted: true });   // a search runs
    await settle(clock);
    await clock.advance(PROBE_MS);
    await settle(clock);
    assert.equal(usb.problem, 'lost', 'not "busy"');
    const tried = serial.plug(makeHub(), { permitted: true });
    await settle(clock);
    await clock.advance(PROBE_MS);
    await settle(clock);
    assert.equal(usb.connected, true, 'and a real hub is still found');
    assert.ok(tried.readable);
  });

test('SerialLink: whole lines, without their carriage returns',
  async assert => {
    const serial = new FakeSerial();
    const board = makeListener();
    const port = serial.plug(board, { permitted: true });
    const lines = [];
    const link = new SerialLink(port, {
      onLine: line => lines.push(line), onLost: () => {},
    });
    await link.open();
    board.say('one\r\ntw');
    board.say('o\nthree');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(lines, ['one', 'two'], 'three is not finished yet');
    await link.close();
    await link.close();   // twice is fine
    assert.equal(port.readable, null, 'the port is closed');
  });

test('USB: disconnect() closes it and stops reconnecting', async assert => {
  const { usb, serial, clock } = makeUsb();
  const port = serial.plug(makeHub(), { permitted: true });
  usb.start();
  await settle(clock);
  await usb.disconnect();
  assert.equal(usb.connected, false);
  assert.equal(usb.problem, 'none');
  assert.equal(port.readable, null, 'closed');
  const again = serial.replug(port);
  await settle(clock);
  assert.equal(usb.connected, false, 'not until connect()');
  serial.willPick(again);
  await usb.connect();
  assert.equal(usb.connected, true);
});

test('USB: a hub that stops answering is dropped, and found again',
  async assert => {
    const { usb, hub, serial, clock } = makeUsb();
    const board = makeHub();
    serial.plug(board, { permitted: true });
    usb.start();
    await settle(clock);
    board.mute = true;   // say, a serial monitor is stealing its answers
    for (let i = 0; i < MISSED_LIMIT; i++) {
      hub.espnow.broadcast(`seq=${i}`).catch(() => {});
    }
    await clock.advance(ANSWER_MS);
    await settle(clock);
    assert.equal(usb.connected, false);
    assert.equal(usb.problem, 'no-answer');
    board.mute = false;
    await clock.advance(RETRY_MS);
    await settle(clock);
    assert.equal(usb.connected, true, 'it came back');
  });

test('USB: set() reaches the hub, and waits through an unplug',
  async assert => {
    const { usb, hub, serial, clock } = makeUsb();
    const room = new Room({
      hub, clock, plugins: [new SceneMachinePlugin()], refreshMs: 1000,
    });
    const errors = [];
    room.on('error', e => errors.push(e));
    room.loadDevices([{
      id: STRIP, plugin: 'scenemachine', name: 'over-01', type: 'strip',
      tags: [],
    }]);
    room.set({}, { effect: 'flame' });   // before any hub: remembered
    const board = makeHub();
    const port = serial.plug(board, { permitted: true });
    usb.start();
    await settle(clock);
    room.hubChanged({ connected: true, hub: hub.report, problem: null });
    await settle(clock);
    assert.equal(board.sent.length, 1, 'delivered on connecting');
    assert.ok(board.sent[0].message.includes('effect=flame'));

    serial.unplug(port);
    await settle(clock);
    await clock.advance(3000);   // three refreshes with no hub
    assert.deepEqual(errors, [], 'no error events while it\'s away');

    serial.plug(board, { permitted: true });
    await settle(clock);
    await clock.advance(1000);
    assert.ok(board.sent.length >= 2, 'the refresh resumed');
  });

test('SceneMachine: hub-changed tells the page, problem and all',
  async assert => {
    const serial = new FakeSerial();
    const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: { serial }, configurable: true, writable: true,
    });
    let sm;
    try {
      assert.deepEqual(SceneMachine.support(),
        { usb: true, via: 'webserial' });
      const port = serial.plug(makeHub({ chip: 'esp32c6' }),
        { permitted: true });
      sm = new SceneMachine({ refreshMs: 0 });
      const seen = [];
      sm.on('hub-changed', status => seen.push(status));
      for (let i = 0; i < 20 && !sm.connected; i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.equal(sm.connected, true);
      assert.equal(sm.hub.chip, 'esp32c6');
      assert.equal(sm.hub.via, 'webserial');
      assert.equal(sm.problem, null);
      serial.unplug(port);
      for (let i = 0; i < 20 && sm.connected; i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.deepEqual(seen.map(s => [s.connected, s.problem]),
        [[true, null], [false, 'lost']]);
      assert.equal(seen.at(-1).hub, null);
    } finally {
      await sm?.disconnect();
      if (had) Object.defineProperty(globalThis, 'navigator', had);
      else delete globalThis.navigator;
    }
  });


/**
 * A SceneMachine on a pretend navigator.serial with one hub plugged in,
 * connected. The real clock runs it, so waits are short and real.
 *
 * @param {object} board from makeHub()
 * @returns {Promise<object>} { sm, serial, port, done } (call done())
 */
async function connectedSm (board) {
  const serial = new FakeSerial();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { serial }, configurable: true, writable: true,
  });
  const port = serial.plug(board, { permitted: true });
  const sm = new SceneMachine({ refreshMs: 0 });
  for (let i = 0; i < 40 && !sm.connected; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const done = async () => {
    await sm.disconnect();
    if (had) Object.defineProperty(globalThis, 'navigator', had);
    else delete globalThis.navigator;
  };
  return { sm, serial, port, done };
}

test('SceneMachine: an OTG hub takes its USB name, restarts, and comes back',
  async assert => {
    const board = makeHub({ chip: 'esp32s3', usb: 'otg' });
    const { sm, serial, port, done } = await connectedSm(board);
    try {
      assert.equal(sm.connected, true);
      // The real hub drops off USB a moment after it answers, and comes
      // back a second or so later.
      board.onRestartUsb = () => setTimeout(() => {
        serial.unplug(port);
        board.uptime = 50;
        setTimeout(() => serial.plug(board, { permitted: true }), 50);
      }, 20);
      const result = await sm.setHubIdentity({
        room: 'choshu-north', name: 'Scene Machine - Choshu North',
      });
      assert.deepEqual(result.unsupported, []);
      assert.equal(board.usbRestarts, 1, 'restarted once');
      assert.equal(sm.connected, true, 'back');
      assert.equal(sm.hub.name, 'Scene Machine - Choshu North');
      assert.equal(sm.hub.room, 'choshu-north');
      await sm.setHubIdentity({
        room: 'choshu-north', name: 'Scene Machine - Choshu North',
      });
      assert.equal(board.usbRestarts, 1, 'the same name: no restart');
    } finally {
      await done();
    }
  });

test('SceneMachine: a hub whose USB name is fixed says so, and keeps its room',
  async assert => {
    const board = makeHub({ chip: 'esp32c3', usb: 'jtag' });
    const { sm, done } = await connectedSm(board);
    try {
      const result = await sm.setHubIdentity({
        room: 'basement', name: 'Scene Machine - Basement',
        url: 'https://example.com/',
      });
      assert.deepEqual(result.unsupported, ['name', 'url']);
      assert.equal(board.usbRestarts, 0);
      assert.equal(sm.hub.room, 'basement');
    } finally {
      await done();
    }
  });

test('SceneMachine: a USB name is printable ASCII, without " or \\',
  async assert => {
    const board = makeHub({ usb: 'otg' });
    const { sm, done } = await connectedSm(board);
    try {
      for (const name of ['Café', 'Say "hi"', 'back\\slash', 'tab\there']) {
        await assert.rejects(sm.setHubIdentity({ name }), TypeError, name);
      }
      assert.equal(board.usbRestarts, 0);
    } finally {
      await done();
    }
  });
