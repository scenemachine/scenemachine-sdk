/**
 * clock.mjs: the real clock, the SDK's one way to tell the time and wait.
 *
 * Why not just call setTimeout() like everyone else? Because of testing.
 * Much of what the SDK does is about time: re-send every state once a
 * second, give up on a silent device after two seconds, wait 400 ms between
 * the steps of an animation. A test that used real timers would have to sit
 * and wait through all of that, and would sometimes fail just because the
 * computer was busy. So the SDK never touches the browser's timers itself:
 * it asks a "clock" object, and whoever creates the SDK decides which clock
 * that is. A real page gets this real one; a test gets a pretend one it
 * controls completely. It's a common trick, often called injecting a clock.
 *
 * Everything in the SDK that waits (the refresh loop, timeouts, sm.sleep())
 * asks a clock instead of calling setTimeout directly. In a page that's this
 * one, the browser's own timers. Tests hand the SDK a fake clock instead
 * (js/tests/fakes/FakeClock.mjs) that they can move forward by hand, so a
 * test of "ten seconds later" runs instantly.
 *
 * A clock has four things:
 * - now(): the time in milliseconds, like Date.now()
 * - setTimeout(fn, ms) and clearTimeout(id): run fn once, later
 * - sleep(ms): a promise that settles after ms
 */

export const realClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: id => globalThis.clearTimeout(id),
  sleep: ms => new Promise(resolve => globalThis.setTimeout(resolve, ms)),
});
