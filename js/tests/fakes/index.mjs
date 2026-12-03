/**
 * index.mjs: the fakes' front door, for testing a page with no hardware.
 *
 * The SDK's own tests use these pretend versions of the things a page
 * can't control: the browser's USB (FakeSerial, with pretend boards to plug
 * into it), the hub behind the SDK (FakeHub), devices on the radio
 * (FakeDevice) and the clock (FakeClock). They're exported here so a page's
 * tests can use them too, and js/build.sh bundles them into
 * dist/scenemachine-sdk-fakes.mjs, beside the SDK's own bundle.
 *
 * Why aren't they in the SDK's bundle? A page never needs them, only its
 * tests, so they stay out of what every page loads.
 *
 * @example
 * import { SceneMachine } from './scenemachine-sdk.mjs';
 * import { FakeSerial, makeHub } from './scenemachine-sdk-fakes.mjs';
 *
 * const serial = new FakeSerial();
 * const hub = makeHub();
 * serial.plug(hub, { permitted: true });
 * Object.defineProperty(navigator, 'serial',
 *   { value: serial, configurable: true });
 * const sm = new SceneMachine({ refreshMs: 0 });   // finds the hub itself
 */

export {
  FakeSerial, FakePort, ERRORS, makeHub, makeListener, makeSilent, makeJunk,
} from './FakeSerial.mjs';
export { FakeHub } from './FakeHub.mjs';
export { FakeDevice, HUB_MAC } from './FakeDevice.mjs';
export { FakeClock } from './FakeClock.mjs';
