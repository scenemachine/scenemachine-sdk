/**
 * dist.test.mjs: tests that the bundles in dist/ are the SDK (js/build.sh).
 *
 * The other tests check the source. These check what pages actually load
 * from a CDN or a copy: that the bundle exports what js/index.mjs does, at
 * the same version, and that a SceneMachine made from it finds a pretend
 * hub on a pretend USB, with the fakes from their own bundle. Whether dist/
 * is up to date with the source is `sh js/build.sh --check`'s job.
 */

import { test } from './runner.mjs';
import * as source from '../index.mjs';
import * as bundle from '../../dist/scenemachine-sdk.mjs';
import * as fakes from '../../dist/scenemachine-sdk-fakes.mjs';

const STRIP = '02:00:00:00:00:01';


/**
 * Waits for check() to be true, a few milliseconds at a time.
 *
 * @param {function(): boolean} check
 * @param {number} [ms] how long to wait at most
 * @returns {Promise<boolean>} whether it came true
 */
async function waitFor (check, ms = 1000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) return false;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return true;
}


test('dist: the bundle exports what index.mjs does', assert => {
  assert.deepEqual(Object.keys(bundle).sort(), Object.keys(source).sort());
  assert.equal(bundle.VERSION, source.VERSION);
  assert.ok(/^\d+\.\d+\.\d+$/.test(bundle.VERSION), 'a version');
});

test('dist: the fakes bundle has the pretend hub, devices and clock',
  assert => {
    for (const name of ['FakeSerial', 'makeHub', 'FakeHub', 'FakeDevice',
      'FakeClock']) {
      assert.equal(typeof fakes[name], 'function', name);
    }
  });

test('dist: a SceneMachine from the bundle finds a hub and a device',
  async assert => {
    const serial = new fakes.FakeSerial();
    const hub = fakes.makeHub();
    serial.plug(hub, { permitted: true });
    const navigator = globalThis.navigator;
    Object.defineProperty(navigator, 'serial',
      { value: serial, configurable: true });
    const sm = new bundle.SceneMachine({ refreshMs: 0 });
    try {
      assert.ok(await waitFor(() => sm.connected), 'connected');
      assert.equal(sm.hub.chip, 'esp32c3');
      // Asked who's there, a strip in no room answers: who it is, then
      // its settings.
      const asked = hub.sent.length;
      const found = sm.discover({ timeoutMs: 200 });
      await waitFor(() => hub.sent.length > asked);
      hub.radio(STRIP, 'iam=calm-mesa-otter&board=esp32c3&lib=0.3.0' +
        '&paired=none&type=strip');
      hub.radio(STRIP, 'cfg=1&of=1&name=calm-mesa-otter');
      const list = await found;
      assert.equal(list.length, 1);
      assert.equal(list[0].paired, 'none');
    } finally {
      await sm.disconnect();
      delete navigator.serial;
    }
  });
