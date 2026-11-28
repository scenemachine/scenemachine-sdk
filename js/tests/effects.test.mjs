/**
 * effects.test.mjs: tests for js/effects/ and the simulator plugin.
 *
 * - The shared frames (docs/test-vectors/effects.json): states arriving at
 *   given times, and the exact pixels each frame must have. The same table
 *   tests the Arduino effects (arduino/tests/effects_test.py), so the
 *   simulator and a strip agree, pixel for pixel.
 * - The math's sample in the same table: every function in math.mjs gives
 *   what the C++ gives, not only where the effects happen to use it.
 * - SimulatedLedsPlugin: a simulated strip is a device like any other, works
 *   with no hub, and mixes with real devices.
 */
import { test } from './runner.mjs';
import * as math from '../effects/math.mjs';
import { Layers } from '../effects/effects.mjs';
import { SimulatedLedsPlugin } from '../plugins/SimulatedLedsPlugin.mjs';
import { fromMessage } from '../internal/message.mjs';
import { makeRoom } from './helpers.mjs';
import table from '../../docs/test-vectors/effects.json' with {
  type: 'json',
};

const hex = c => [c.r, c.g, c.b]
  .map(n => n.toString(16).padStart(2, '0')).join('');

// ---- The shared frames (docs/test-vectors/effects.json) ----

for (const c of table.cases) {
  test(`frames: ${c.about}`, assert => {
    const layers = new Layers();
    for (const step of c.steps) {
      if ('state' in step) {
        assert.equal(layers.setState(step.state, step.at), step.known,
          `state at ${step.at}`);
      } else {
        const pixels = [];
        for (let i = 0; i < c.pixels; i++) {
          pixels.push(hex(layers.draw(step.frame, i, c.pixels)));
        }
        assert.deepEqual(pixels, step.pixels, `frame at ${step.frame}`);
      }
    }
  });
}

// ---- The math's sample ----

test('math: sin8_C and ease8InOutQuad, every input', assert => {
  for (let i = 0; i < 256; i++) {
    assert.equal(math.sin8_C(i), table.math.sin8_C[i], `sin8_C(${i})`);
    assert.equal(math.ease8InOutQuad(i), table.math.ease8InOutQuad[i],
      `ease8InOutQuad(${i})`);
  }
});

for (const name of ['scale8', 'scale8_video', 'qadd8', 'qsub8', 'blend8',
  'inoise8', 'beatsin8']) {
  test(`math: ${name}`, assert => {
    for (const row of table.math[name]) {
      const args = row.slice(0, -1);
      let got;
      if (name === 'beatsin8') {
        const [bpm, low, high, ms, phase] = args;
        got = math.beatsin8(bpm, low, high, ms, 0, phase);
      } else {
        got = math[name](...args);
      }
      assert.equal(got, row.at(-1), `${name}(${args.join(', ')})`);
    }
  });
}

test('math: hash32 and random3', assert => {
  for (const [x, out] of table.math.hash32) {
    assert.equal(math.hash32(x), out, `hash32(${x})`);
  }
  for (const [a, b, c, out] of table.math.random3) {
    assert.equal(math.random3(a, b, c), out, `random3(${a}, ${b}, ${c})`);
  }
});

// ---- SimulatedLedsPlugin ----

// A room with one simulated candle, on a clock the test moves by hand.
function makeSimRoom (options = {}) {
  let now = 0;
  const leds = new SimulatedLedsPlugin({ now: () => now });
  const made = makeRoom({ plugins: [leds], ...options });
  made.room.loadDevices([
    ...made.room.devices.filter(d => d.plugin === 'scenemachine'),
    { id: 'sim-1', plugin: 'simulated-leds', name: 'candle', type: 'led',
      tags: ['odd'], settings: { pixels: 3 } },
  ]);
  return { ...made, leds, setNow: ms => { now = ms; } };
}

test('simulator: a state reaches a simulated strip, with no hub at all',
  async assert => {
    const { room, leds, setNow } = makeSimRoom({ hub: false });
    room.set({ name: 'candle' }, { effect: 'solid', color: '#ff3300' });
    await Promise.resolve();
    setNow(100);
    assert.deepEqual(leds.colors(room.device('candle')).map(hex),
      ['ff3300', 'ff3300', 'ff3300']);
  });

test('simulator: it draws what the device would, fade and all',
  async assert => {
    const { room, leds, setNow } = makeSimRoom({ hub: false });
    room.set({ name: 'candle' }, { effect: 'flame' });
    await Promise.resolve();
    setNow(1000);
    room.set({ name: 'candle' }, { effect: 'off', fade: 2000 });
    await Promise.resolve();

    const layers = new Layers();
    layers.setState('effect=flame', 0);
    layers.setState('effect=off&fade=2000', 1000);
    for (const ms of [1000, 1500, 2999, 3000]) {
      const expected = [0, 1, 2].map(i => hex(layers.draw(ms, i, 3)));
      assert.deepEqual(leds.colors(room.device('candle'), ms).map(hex),
        expected, `at ${ms}`);
    }
  });

test('simulator: real and simulated devices share tags', async assert => {
  const { room, hub, leds } = makeSimRoom();
  room.set({ tags: ['odd'] }, { effect: 'solid', color: '#00ff00' });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(hub.messages.length, 1, 'the real strip got a broadcast');
  assert.deepEqual(fromMessage(hub.messages[0]).values,
    { effect: 'solid', color: '00ff00' });
  assert.equal(hex(leds.colors(room.device('candle'))[0]), '00ff00');
});

test('simulator: setConfirmed confirms simulated strips, hub or not',
  async assert => {
    const { room } = makeSimRoom({ hub: false });
    const result = await room.setConfirmed({ name: 'candle' },
      { effect: 'throb' });
    assert.deepEqual(result.confirmed, ['candle']);
  });

test('simulator: with no hub, setConfirmed names only the real devices ' +
  'as missing', async assert => {
  const { room } = makeSimRoom({ hub: false });
  try {
    await room.setConfirmed({ tags: ['odd'] }, { effect: 'off' });
    assert.fail('resolved', 'a rejection');
  } catch (error) {
    assert.deepEqual(error.missing, ['over-01']);
  }
});

test('simulator: an unknown effect becomes an "error" event',
  async assert => {
    const { room, errors } = makeSimRoom({ hub: false });
    room.set({ name: 'candle' }, { effect: 'fire' });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(errors.length, 1);
    assert.ok(/fire/.test(errors[0].error.message));
  });

test('simulator: pixels come from settings.pixels, or 1', assert => {
  const leds = new SimulatedLedsPlugin({ now: () => 0 });
  assert.equal(leds.colors({ id: 'a', settings: { pixels: 12 } }).length, 12);
  assert.equal(leds.colors({ id: 'b', settings: {} }).length, 1);
});

test('simulator: the clock wraps like millis()', assert => {
  const leds = new SimulatedLedsPlugin({ now: () => 2 ** 32 + 5.7 });
  assert.equal(leds.time(), 5);
});
