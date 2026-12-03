/**
 * update.test.mjs: tests for firmware updates (milestone 11): the
 * manifest, and sending an image to a device over the radio, through
 * SceneMachinePlugin, with a pretend device (fakes/FakeDevice.mjs) that
 * answers as the Arduino library does: losing chunks, refusing the wrong
 * image, going quiet.
 */
import { test } from './runner.mjs';
import { Room } from '../internal/Room.mjs';
import { SceneMachine } from '../SceneMachine.mjs';
import { SceneMachinePlugin, UPDATE_SILENT_MS } from
  '../plugins/SceneMachinePlugin.mjs';
import {
  compareVersions, newestImage, readManifest, downloadImage, base64url,
} from '../internal/firmware.mjs';
import { FakeClock } from './fakes/FakeClock.mjs';
import { FakeHub } from './fakes/FakeHub.mjs';
import { FakeDevice, HUB_MAC } from './fakes/FakeDevice.mjs';

const MAC = '7C:DF:A1:9E:0B:C3';

// A made-up image: not a whole number of chunks, so the last one is short.
const IMAGE = new Uint8Array(240 * 40 + 17).map((_, i) => (i * 7 + 3) % 256);

// Its manifest entry, with the signature the fake device takes.
const ENTRY = {
  name: 'hello-leds', board: 'esp32c3', version: '1.1.0', url: 'img.bin',
  size: IMAGE.length, sha256: 'not-checked-by-the-fake', signature:
    'S'.repeat(86),
};


// A room, a fake hub, and one pretend device in range, found.
async function setup () {
  const clock = new FakeClock();
  const hub = new FakeHub();
  hub.report = { room: 'basement', mac: HUB_MAC };
  const device = new FakeDevice(hub, MAC);
  device.expectImage = IMAGE;
  FakeDevice.answerFor(hub, [device]);
  const room = new Room({ hub, clock, plugins: [new SceneMachinePlugin()],
    refreshMs: 0 });
  const [found] = await settled(clock, room.discover());
  return { clock, hub, device, room, found };
}

// Runs a call while moving the fake clock, until it's settled.
async function settled (clock, promise, ms = 60000) {
  let done = false;
  const watched = promise.finally(() => { done = true; });
  watched.catch(() => {});   // looked at by the caller, once it's settled
  for (let t = 0; t < ms && !done; t += 50) await clock.advance(50);
  return watched;
}


test('firmware: versions compare number by number', assert => {
  assert.ok(compareVersions('0.2.10', '0.2.9') > 0);
  assert.ok(compareVersions('0.3', '0.2.99') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0') === 0);
  assert.ok(compareVersions('1.0', '1.0.1') < 0);
});

test('firmware: the newest image for a name and board', assert => {
  const manifest = { images: [
    { ...ENTRY, version: '1.0.0' },
    { ...ENTRY, version: '1.2.0' },
    { ...ENTRY, version: '1.10.0', board: 'esp32s3' },
    { ...ENTRY, version: '9.0.0', name: 'kauf-bulb' },
  ] };
  assert.equal(newestImage(manifest, 'hello-leds', 'esp32c3').version, '1.2.0');
  assert.equal(newestImage(manifest, 'hello-leds', 'esp8266'), null);
});

test('firmware: a manifest that can\'t be read says so', async assert => {
  const missing = async () => ({ ok: false, status: 404 });
  const error = await assert.rejects(readManifest('https://x/m.json', missing),
    Error, 'a 404');
  assert.equal(error?.code, 'manifest');
  const empty = async () => ({ ok: true, json: async () => ({}) });
  const error2 = await assert.rejects(readManifest('https://x/m.json', empty),
    Error, 'no images');
  assert.equal(error2?.code, 'manifest');
});

test('firmware: an image is checked against its entry', async assert => {
  const sha = base64url(new Uint8Array(
    await crypto.subtle.digest('SHA-256', IMAGE)));
  const entry = { ...ENTRY, sha256: sha };
  let asked = '';
  const fetchFn = async url => {
    asked = url;
    return { ok: true, arrayBuffer: async () => IMAGE.buffer.slice(0) };
  };
  const bytes = await downloadImage({ url: 'https://x/fw/manifest.json' },
    entry, fetchFn);
  assert.equal(asked, 'https://x/fw/img.bin', 'relative to the manifest');
  assert.equal(bytes.length, IMAGE.length);
  const error = await assert.rejects(downloadImage({ url: 'https://x/m' },
    { ...entry, sha256: 'x' + sha.slice(1) }, fetchFn), Error, 'wrong sha');
  assert.equal(error?.code, 'corrupt');
});

test('update: the whole image reaches the device, with progress',
  async assert => {
    const { clock, device, room, found } = await setup();
    assert.equal(found.firmwareName, 'hello-leds');
    assert.equal(found.flash, 4);
    const progress = [];
    await settled(clock, room.updateFirmware(found, IMAGE, ENTRY,
      { onProgress: p => progress.push(p.have) }));
    assert.ok(device.updated, 'the device has it');
    assert.equal(device.received.length, IMAGE.length);
    assert.equal(progress.at(-1), IMAGE.length, 'ends at 100%');
    assert.ok(progress.length > 3, 'with steps along the way');
  });

test('update: lost chunks are sent again, from where the device got to',
  async assert => {
    const { clock, hub, device, room, found } = await setup();
    device.loseChunks = new Set([3, 17, 18, 39]);
    await settled(clock, room.updateFirmware(found, IMAGE, ENTRY));
    assert.ok(device.updated);
    assert.ok(hub.chunks > 41, `some sent again (${hub.chunks} in all)`);
  });

test('update: the wrong image is refused, saying why', async assert => {
  const cases = [
    [{ ...ENTRY, name: 'kauf-bulb' }, 'name'],
    [{ ...ENTRY, board: 'esp8266' }, 'board'],
    [{ ...ENTRY, version: '0.9.0' }, 'older'],
    [{ ...ENTRY, signature: 'B'.repeat(86) }, 'sig'],
  ];
  for (const [entry, why] of cases) {
    const { clock, device, room, found } = await setup();
    const error = await assert.rejects(
      settled(clock, room.updateFirmware(found, IMAGE, entry)), Error, why);
    assert.equal(error?.code, 'refused');
    assert.equal(error?.why, why);
    assert.ok(!device.updated);
  }
});

test('update: an older version goes on only when asked to', async assert => {
  const { clock, device, room, found } = await setup();
  await settled(clock, room.updateFirmware(found, IMAGE,
    { ...ENTRY, version: '0.9.0' }, { downgrade: true }));
  assert.ok(device.updated);
});

test('update: an image that isn\'t what was signed is refused at the end',
  async assert => {
    const { clock, device, room, found } = await setup();
    const tampered = IMAGE.slice();
    tampered[5000] ^= 0x55;
    const error = await assert.rejects(
      settled(clock, room.updateFirmware(found, tampered, ENTRY)), Error);
    assert.equal(error?.why, 'hash');
    assert.ok(!device.updated);
  });

test('update: a device that goes quiet is given up on', async assert => {
  const { clock, device, room, found } = await setup();
  device.silent = true;
  const error = await assert.rejects(settled(clock,
    room.updateFirmware(found, IMAGE, ENTRY), UPDATE_SILENT_MS + 5000), Error);
  assert.equal(error?.code, 'no-answer');
});

test('SceneMachine: checkFirmware lists who is behind the manifest',
  async assert => {
    const manifest = { images: [
      { ...ENTRY, version: '1.1.0' },
      { ...ENTRY, name: 'kauf-bulb', board: 'esp8266', version: '0.3.0' },
    ] };
    const fetchFn = async () => ({ ok: true, json: async () => manifest });
    const sm = new SceneMachine({ refreshMs: 0, fetch: fetchFn,
      firmwareManifest: 'https://x/m.json' });
    const found = [
      { id: 'A', name: 'a', board: 'esp32c3', firmware: '1.0.0',
        firmwareName: 'hello-leds' },
      { id: 'B', name: 'b', board: 'esp32c3', firmware: '1.1.0',
        firmwareName: 'hello-leds' },
      { id: 'C', name: 'c', board: 'esp32c3', firmware: '1.0.0',
        firmwareName: null },
    ];
    const behind = await sm.checkFirmware({ found });
    assert.deepEqual(behind.map(b => [b.name, b.current, b.latest]),
      [['a', '1.0.0', '1.1.0']], 'only the one behind, with a name');
    assert.equal(behind[0].manifest, 'https://x/m.json');
  });
