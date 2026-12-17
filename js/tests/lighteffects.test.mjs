/**
 * lighteffects.test.mjs: tests for js/lighteffects.mjs, the effects as data.
 *
 * The descriptions are held to the simulator, which the shared frames hold
 * to the firmware (effects.test.mjs). So a default here is checked by
 * drawing: an effect with the default given in full must draw exactly what
 * it draws with the key left out. And every key it lists must change the
 * drawing, so a description can't list a key its effect never reads.
 */
import { test } from './runner.mjs';
import { LIGHT_EFFECTS, LIGHT_KEYS } from '../lighteffects.mjs';
import { Layers } from '../effects/effects.mjs';
import { toMessage } from '../internal/message.mjs';
import * as index from '../index.mjs';

const PIXELS = 40;
const TIMES = Array.from({ length: 80 }, (_, i) => i * 250);

/** A state's message, as a page's set() would send it. */
const message = values => toMessage({ seq: 1, values }).replace(/^seq=1&?/, '');

/** Every pixel at every time in TIMES, for one state. */
function frames (values) {
  const layers = new Layers();
  if (!layers.setState(message(values), 0)) return null;
  return TIMES.map(t => {
    const row = [];
    for (let i = 0; i < PIXELS; i++) {
      const c = layers.draw(t, i, PIXELS);
      row.push(c.r, c.g, c.b);
    }
    return row.join(',');
  }).join(';');
}

/** A value for the key unlike its default, to see that the key is read. */
function other (key) {
  switch (key.kind) {
    case 'color': return key.default === '#00ff00' ? '#ff00ff' : '#00ff00';
    case 'colors': return ['#00ff00', '#ff00ff', '#0000ff'];
    case 'positions': return ['0%', '20%', '70%'];
    default: {
      const target = key.default === undefined || key.default > (key.min + key.max) / 2
        ? key.min + (key.max - key.min) * 0.2 : key.min + (key.max - key.min) * 0.8;
      return key.step >= 1 ? Math.round(target) : target;
    }
  }
}

/** A state that shows a key's work: stripes need two bands to place. */
function base (effect, key) {
  if (effect.name === 'stripes' && key.key !== 'colors') {
    return { effect: 'stripes', colors: ['#ff0000', '#0000ff', '#00ff00'] };
  }
  return { effect: effect.name };
}

test('lighteffects: every effect is one the simulator knows', assert => {
  for (const effect of LIGHT_EFFECTS) {
    assert.ok(frames({ effect: effect.name }) !== null, effect.name);
  }
  assert.equal(new Set(LIGHT_EFFECTS.map(e => e.name)).size, LIGHT_EFFECTS.length, 'names are unique');
});

test('lighteffects: every key is well formed', assert => {
  const kinds = ['color', 'colors', 'number', 'positions'];
  for (const effect of LIGHT_EFFECTS) {
    assert.ok(effect.label, `${effect.name} has a label`);
    for (const key of [...effect.keys, ...LIGHT_KEYS]) {
      const where = `${effect.name}.${key.key}`;
      assert.ok(kinds.includes(key.kind), `${where} kind`);
      assert.ok(key.label, `${where} label`);
      assert.ok(/^[a-z][A-Za-z0-9]{0,11}$/.test(key.key), `${where} key`);
      if (key.kind === 'number') {
        assert.ok(key.min < key.max && key.step > 0, `${where} range`);
        if (key.default !== undefined) {
          assert.ok(key.default >= key.min && key.default <= key.max, `${where} default in range`);
        }
        if (key.warnAbove !== undefined) {
          assert.ok(key.warnAbove > key.min && key.warnAbove < key.max, `${where} warnAbove`);
        }
      }
      if (key.kind === 'colors' || key.kind === 'positions') {
        assert.ok(key.max >= 1, `${where} max`);
      }
    }
  }
});

test('lighteffects: a default given in full draws what leaving it out draws', assert => {
  for (const effect of LIGHT_EFFECTS) {
    for (const key of [...effect.keys, ...LIGHT_KEYS]) {
      if (key.default === undefined) continue;
      const values = base(effect, key);
      assert.equal(frames({ ...values, [key.key]: key.default }), frames(values),
        `${effect.name}.${key.key} = ${key.default}`);
    }
  }
});

test('lighteffects: every key an effect lists changes what it draws', assert => {
  for (const effect of LIGHT_EFFECTS) {
    for (const key of effect.keys) {
      const values = base(effect, key);
      assert.ok(frames({ ...values, [key.key]: other(key) }) !== frames(values),
        `${effect.name}.${key.key}`);
    }
  }
});

test('lighteffects: the lists are frozen, and exported from index.mjs', assert => {
  assert.equal(index.LIGHT_EFFECTS, LIGHT_EFFECTS);
  assert.equal(index.LIGHT_KEYS, LIGHT_KEYS);
  assert.ok(Object.isFrozen(LIGHT_EFFECTS) && Object.isFrozen(LIGHT_EFFECTS[0].keys[0]));
  assert.deepEqual(index.kelvinToRgb(2700), { r: 0xff, g: 0xa6, b: 0x56 }, 'kelvinToRgb, as EFFECTS.md says 2700K mixes');
});
