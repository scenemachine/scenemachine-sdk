/**
 * setup.test.mjs: tests for setting devices up (milestone 7): who's there,
 * blink, pairing, settings, and letting go, through Room and
 * SceneMachinePlugin, with pretend devices (fakes/FakeDevice.mjs) that
 * answer as the Arduino library does.
 */
import { test } from './runner.mjs';
import { Room } from '../internal/Room.mjs';
import { SceneMachinePlugin } from '../plugins/SceneMachinePlugin.mjs';
import { SimulatedLedsPlugin } from '../plugins/SimulatedLedsPlugin.mjs';
import { decodeMessage, MAX_MESSAGE } from '../internal/message.mjs';
import { FakeClock } from './fakes/FakeClock.mjs';
import { FakeHub } from './fakes/FakeHub.mjs';
import { FakeDevice, HUB_MAC } from './fakes/FakeDevice.mjs';

const MAC_A = '7C:DF:A1:9E:0B:C3';   // proud-bayou-sailor
const MAC_B = 'AA:BB:CC:12:34:56';   // cheerful-coral-ghost


/**
 * A room with no devices loaded, a fake hub that says it's in room
 * "basement", and two pretend devices in range.
 */
function setupRoom ({ discoverOnConnect = false } = {}) {
  const clock = new FakeClock();
  const hub = new FakeHub();
  hub.report = { room: 'basement', mac: HUB_MAC };
  const a = new FakeDevice(hub, MAC_A);
  const b = new FakeDevice(hub, MAC_B, { name: 'sketch-name',
    tags: 'candle' });
  FakeDevice.answerFor(hub, [a, b]);
  const room = new Room({ hub, clock, plugins: [new SceneMachinePlugin()],
    refreshMs: 0, discoverOnConnect });
  const errors = [];
  const changes = [];
  room.on('error', e => errors.push(e));
  room.on('devices-changed', e => changes.push(e.list));
  return { room, hub, clock, a, b, errors, changes };
}


// Runs a call while moving the fake clock, until it's settled.
async function settled (clock, promise, ms = 4000) {
  let done = false;
  const watched = promise.finally(() => { done = true; });
  for (let t = 0; t < ms && !done; t += 50) await clock.advance(50);
  return watched;
}


test('setup: discover asks who\'s there, and hears every device',
  async assert => {
    const { room, hub, clock, errors } = setupRoom();
    const found = await settled(clock, room.discover());
    assert.equal(hub.sent[0].to, '*');
    assert.ok(/^who=\d+$/.test(hub.sent[0].message), hub.sent[0].message);
    assert.equal(found.length, 2);
    const a = found.find(f => f.id === MAC_A);
    assert.equal(a.nickname, 'proud-bayou-sailor');
    assert.equal(a.name, 'proud-bayou-sailor');
    assert.equal(a.type, 'led');
    assert.deepEqual(a.tags, []);
    assert.equal(a.paired, 'none');
    assert.equal(a.firmware, '1.0.0', 'the sketch\'s own version');
    assert.equal(a.library, '0.2.0');
    assert.equal(a.pk.length, 43, 'a device in no room offers its key');
    assert.deepEqual(a.settings,
      { pixels: 3, order: 'grb', power: 0, reversed: 0, window: 0 });
    const b = found.find(f => f.id === MAC_B);
    assert.equal(b.name, 'sketch-name');
    assert.deepEqual(b.tags, ['candle']);
    assert.equal(room.devices.length, 0, 'none is paired here yet');
    assert.equal(errors.length, 0);
  });

test('setup: each discover asks with a new number', async assert => {
  const { room, hub, clock } = setupRoom();
  await settled(clock, room.discover());
  await settled(clock, room.discover());
  const [first, second] = hub.sent.map(s => decodeMessage(s.message).who);
  assert.ok(second > first, `${second} after ${first}`);
});

test('setup: identify makes a found device blink', async assert => {
  const { room, hub, clock, a } = setupRoom();
  const [found] = (await settled(clock, room.discover()))
    .filter(f => f.id === MAC_A);
  await room.identify(found);
  await clock.advance(10);
  assert.deepEqual(hub.sent.at(-1), { to: MAC_A, message: 'blink=1' });
  assert.equal(a.blinks, 1);
});

test('setup: addDevice pairs it, names it, keeps it', async assert => {
  const { room, hub, clock, a, changes } = setupRoom();
  const found = (await settled(clock, room.discover()))
    .find(f => f.id === MAC_A);
  const device = await settled(clock, room.addDevice(found,
    { name: 'ceiling', tags: ['over'], pixels: 371, power: 12000 }));
  const toA = hub.sent.filter(s => s.to === MAC_A).map(s => s.message);
  const toHub = hub.sent.filter(s => s.to === 'hub').map(s => s.message);
  assert.equal(toHub[0], `pair ${MAC_A} ${found.pk} basement`,
    'the hub pairs it, with the key exchange');
  assert.ok(toA.includes(
    'cfg=1&keep=1&name=ceiling&pixels=371&power=12000&tags=over'), toA);
  assert.ok(a.paired);
  assert.equal(a.kept.pixels, 371, 'the device keeps it');
  assert.equal(device.name, 'ceiling');
  assert.equal(device.nickname, 'proud-bayou-sailor');
  assert.equal(device.board, 'esp32c3', 'its chip, from what it said');
  assert.equal(device.firmware, '1.0.0');
  assert.deepEqual(device.tags, ['over']);
  assert.equal(device.settings.pixels, 371);
  assert.equal(room.device('ceiling').id, MAC_A);
  assert.ok(changes.length >= 1, 'devices-changed fired');
  assert.deepEqual(changes.at(-1).map(d => d.name), ['ceiling']);
});

test('setup: a new page learns the room from its devices', async assert => {
  const { room, hub, clock } = setupRoom();
  const found = (await settled(clock, room.discover()))
    .find(f => f.id === MAC_A);
  await settled(clock, room.addDevice(found, { name: 'ceiling' }));

  const room2 = new Room({ hub, clock, plugins: [new SceneMachinePlugin()],
    refreshMs: 0, discoverOnConnect: true });
  room2.hubChanged({ connected: true, hub: hub.report, problem: null });
  await clock.advance(2000);
  assert.deepEqual(room2.devices.map(d => d.name), ['ceiling']);
  assert.equal(room2.device('ceiling').settings.pixels, 3);
});

test('setup: updateDevice without keep shows it, then keep saves it',
  async assert => {
    const { room, hub, clock, a } = setupRoom();
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    await settled(clock, room.addDevice(found, { name: 'ceiling' }));
    await settled(clock, room.updateDevice('ceiling', { pixels: 360 },
      { keep: false }));
    assert.equal(hub.sent.at(-1).message, 'cfg=1&pixels=360');
    assert.equal(a.settings.pixels, 360);
    assert.equal(a.kept.pixels, 3, 'not kept yet');
    assert.equal(room.device('ceiling').settings.pixels, 360);
    await settled(clock, room.updateDevice('ceiling', {}));
    assert.equal(hub.sent.at(-1).message, 'cfg=1&keep=1');
    assert.equal(a.kept.pixels, 360);
  });

test('setup: renaming, reversing and clearing tags', async assert => {
  const { room, hub, clock, b } = setupRoom();
  const found = (await settled(clock, room.discover()))
    .find(f => f.id === MAC_B);
  await settled(clock, room.addDevice(found));
  await settled(clock, room.updateDevice('sketch-name',
    { name: 'table', tags: [], reversed: true, window: [150, 400] }));
  assert.equal(hub.sent.at(-1).message,
    'cfg=1&clear=tags&keep=1&name=table&reversed=1&window=150,400');
  assert.deepEqual(b.settings.window, [150, 400]);
  const device = room.device('table');
  assert.deepEqual(device.tags, []);
  assert.equal(device.settings.reversed, 1);
  assert.equal(room.device('sketch-name'), undefined);
});

test('setup: names are checked before anything is sent', async assert => {
  const { room, hub, clock } = setupRoom();
  const found = await settled(clock, room.discover());
  await settled(clock, room.addDevice(found[0], { name: 'one' }));
  const sentBefore = hub.sent.length;
  await assert.rejects(room.addDevice(found[1], { name: 'one' }), TypeError,
    'a name taken');
  await assert.rejects(room.addDevice(found[1], { name: 'two words' }),
    TypeError, 'a space');
  await assert.rejects(room.updateDevice('one', { tags: 'a,b' }), TypeError,
    'tags as a string');
  await assert.rejects(room.updateDevice('nobody', {}), TypeError);
  await assert.rejects(room.updateDevice('one', { name: 'n'.repeat(33) }),
    RangeError, 'a name over 32');
  await assert.rejects(room.updateDevice('one',
    { tags: ['t'.repeat(40), 'u'.repeat(24)] }), RangeError,
  'tags over 64 in all');
  await assert.rejects(room.updateDevice('one', { keep: 1 }), TypeError,
    'a setting named keep');
  assert.equal(hub.sent.length, sentBefore);
});

test('setup: a long list of changes goes in several messages, keep last',
  async assert => {
    const { room, hub, clock } = setupRoom();
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    await settled(clock, room.addDevice(found));
    const tags = ['ceiling', 'over', 'north-wall', 'odd', 'main-room',
      'tag-six', 'seven'];
    const name = 'a-rather-long-name-for-one-strip';
    await settled(clock, room.updateDevice(found.name,
      { name, tags, pixels: 371, window: [150, 400],
        palette: ['#ff0000', '#00ff00', '#0000ff', '#ffff00'],
        greeting: 'hello-there-general' }));
    const cfgs = hub.sent.filter(s => s.to === MAC_A &&
      s.message.startsWith('cfg=')).slice(-2).map(s => s.message);
    assert.ok(cfgs.every(m => m.length <= MAX_MESSAGE));
    assert.ok(!cfgs[0].includes('keep'), cfgs[0]);
    assert.ok(cfgs[1].includes('keep=1'), cfgs[1]);
    assert.equal(room.device(name).tags.length, 7);
  });

test('setup: removeDevice unpairs it and drops it', async assert => {
  const { room, hub, clock, a } = setupRoom();
  const found = (await settled(clock, room.discover()))
    .find(f => f.id === MAC_A);
  await settled(clock, room.addDevice(found, { name: 'ceiling',
    pixels: 371 }));
  await settled(clock, room.removeDevice('ceiling'));
  assert.equal(hub.sent.filter(s => s.to === MAC_A).at(-1).message,
    'unpair=1');
  assert.ok(!a.paired);
  assert.equal(a.kept.pixels, 3, 'back to the sketch\'s');
  assert.equal(room.devices.length, 0);
});

test('setup: a device in another room says so, and can\'t be taken',
  async assert => {
    const { room, hub, clock, a } = setupRoom();
    a.pairElsewhere('02:00:00:00:00:0B', 'gaming-room');
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    assert.equal(found.paired, 'other');
    assert.equal(found.room, 'gaming-room');
    assert.equal(found.pk, null, 'a paired device offers no key');
    const sentBefore = hub.sent.length;
    const error = await assert.rejects(
      room.addDevice(found, { name: 'ceiling' }), Error);
    assert.equal(error.code, 'paired-elsewhere');
    assert.equal(hub.sent.length, sentBefore, 'nothing was sent');
  });

test('setup: a device whose firmware has no key can\'t be paired',
  async assert => {
    const { room, clock } = setupRoom();
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    const error = await assert.rejects(room.addDevice({ ...found, pk: null }),
      Error);
    assert.equal(error.code, 'no-key');
  });

test('setup: a paired device is heard only when its message checked out',
  async assert => {
    const { room, hub, clock } = setupRoom();
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    await settled(clock, room.addDevice(found, { name: 'ceiling' }));
    const events = [];
    room.on('device-event', e => events.push(e.event));
    hub.deviceSays(MAC_A, 'evt=solved&es=1', -60, 'none');
    hub.deviceSays(MAC_A, 'evt=solved&es=2', -60, 'bad');
    hub.deviceSays(MAC_A, 'evt=solved&es=3', -60, 'old');
    hub.deviceSays(MAC_A, 'evt=solved&es=4', -60, 'ok');
    await clock.advance(10);
    assert.deepEqual(events, ['solved'], 'only the one that checked out');
  });

test('setup: a device in no room is heard unsigned, never bad',
  async assert => {
    const { room, hub, clock } = setupRoom();
    room.loadDevices([{ id: MAC_B, plugin: 'scenemachine', name: 'desk',
      type: 'led' }]);
    const events = [];
    room.on('device-event', e => events.push(e.values.es ?? e.event));
    hub.deviceSays(MAC_B, 'evt=solved&es=1', -60, 'none');
    hub.deviceSays(MAC_B, 'evt=forged&es=2', -60, 'bad');
    await clock.advance(10);
    assert.deepEqual(events, ['solved']);
  });

test('setup: a device another room took stays until it\'s removed',
  async assert => {
    const { room, clock, a } = setupRoom();
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    await settled(clock, room.addDevice(found, { name: 'ceiling' }));
    // Reset at its power and paired by another room: what it says now is
    // signed with that room's key, so this room can't believe it.
    a.pairElsewhere('02:00:00:00:00:0B', 'gaming-room');
    await settled(clock, room.discover());
    assert.equal(room.devices.length, 1, 'unchecked, so not believed');
    const result = await settled(clock, room.removeDevice('ceiling'));
    assert.deepEqual(result, { unpaired: false });
    assert.equal(room.devices.length, 0);
  });

test('setup: a device that never answers fails with no-answer',
  async assert => {
    const { room, clock, a } = setupRoom();
    const found = (await settled(clock, room.discover()))
      .find(f => f.id === MAC_A);
    a.silent = true;
    const error = await settled(clock,
      assert.rejects(room.addDevice(found), Error));
    assert.equal(error.code, 'no-answer');
  });

test('setup: paired devices take states only from their hub',
  async assert => {
    const { room, hub, clock, a } = setupRoom();
    a.pairElsewhere('02:00:00:00:00:0B', 'gaming-room');
    room.loadDevices([{ id: MAC_A, plugin: 'scenemachine', name: 'x',
      type: 'led' }]);
    room.set({}, { effect: 'flame' });
    await clock.advance(10);
    assert.equal(hub.sent.length, 1);
    assert.equal(a.states.length, 0, 'the fake device ignored it');
  });

test('setup: with no hub, setting up fails with lost', async assert => {
  const clock = new FakeClock();
  const room = new Room({ clock, plugins: [new SceneMachinePlugin()],
    refreshMs: 0 });
  const error = await assert.rejects(room.discover(), Error);
  assert.equal(error.code, 'lost');
});

test('setup: a renamed room reaches the devices paired here',
  async assert => {
    const { room, hub, clock, a, b } = setupRoom();
    const found = await settled(clock, room.discover());
    await settled(clock, room.addDevice(found.find(f => f.id === MAC_A),
      { name: 'ceiling' }));
    b.silent = true;
    room.loadDevices([...room.devices, { id: MAC_B, plugin: 'scenemachine',
      name: 'gone', type: 'led' }]);
    const missed = await settled(clock, room.renameRoom('cellar'));
    assert.equal(hub.sent.filter(s => s.to === MAC_A).at(-1).message,
      'room=cellar');
    assert.equal(a.room, 'cellar');
    assert.deepEqual(missed, ['gone']);
    assert.equal(b.room, null, 'never paired, never told');
  });

// ---- Simulated strips are set up the same way ----

function simRoom () {
  let now = 0;
  const leds = new SimulatedLedsPlugin({ now: () => now });
  const room = new Room({ clock: new FakeClock(), plugins: [leds],
    refreshMs: 0 });
  room.loadDevices([{ id: 'sim-1', plugin: 'simulated-leds', name: 'strip',
    type: 'led', settings: { pixels: 4 } }]);
  return { room, leds, setNow: ms => { now = ms; } };
}

test('setup: a simulated strip takes settings, with no hub', async assert => {
  const { room, leds } = simRoom();
  await room.updateDevice('strip', { name: 'sim', pixels: 6,
    reversed: true });
  const device = room.device('sim');
  assert.equal(device.settings.pixels, 6);
  assert.equal(leds.colors(device).length, 6);
});

test('setup: a simulated strip reversed draws from the other end',
  async assert => {
    const { room, leds } = simRoom();
    const state = { effect: 'stripes', colors: ['#ff0000', '#0000ff'],
      starts: [0, 1] };
    room.set({}, state);
    await new Promise(resolve => setTimeout(resolve, 0));
    const ahead = leds.colors(room.device('strip'), 0);
    await room.updateDevice('strip', { reversed: true });
    const back = leds.colors(room.device('strip'), 0);
    assert.deepEqual(back, [...ahead].reverse());
  });

test('setup: a simulated window is part of a longer strip', async assert => {
  const { room, leds } = simRoom();
  room.set({}, { effect: 'stripes', colors: ['#ff0000', '#0000ff'],
    starts: ['0%', '50%'] });
  await new Promise(resolve => setTimeout(resolve, 0));
  await room.updateDevice('strip', { window: [4, 8] });
  const second = leds.colors(room.device('strip'), 0);
  assert.ok(second.every(c => c.b === 255 && c.r === 0),
    'pixels 4 to 7 of 8 are the blue half');
  await room.updateDevice('strip', { window: [0, 8] });
  const first = leds.colors(room.device('strip'), 0);
  assert.ok(first.every(c => c.r === 255 && c.b === 0), 'the red half');
});

test('setup: a simulated strip blinks', async assert => {
  const { room, leds, setNow } = simRoom();
  await room.identify(room.device('strip'));
  const device = room.device('strip');
  assert.deepEqual(leds.colors(device, 100)[0], { r: 255, g: 255, b: 255 });
  assert.deepEqual(leds.colors(device, 300)[0], { r: 0, g: 0, b: 0 });
  setNow(5000);
  assert.deepEqual(leds.colors(device, 5000)[0], { r: 0, g: 0, b: 0 });
});

test('setup: removing a simulated strip', async assert => {
  const { room } = simRoom();
  await room.removeDevice('strip');
  assert.equal(room.devices.length, 0);
});
