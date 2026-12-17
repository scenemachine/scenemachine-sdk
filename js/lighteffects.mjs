/**
 * lighteffects.mjs: what each LED effect takes, as data a page can build a
 * form from (docs/EFFECTS.md has the same, in words).
 *
 * Why describe the effects here, rather than let each page list them? The
 * SDK already knows every effect's keys and defaults: they're how a device
 * reads a state. A page that offers effects (an effect editor, a test page)
 * would otherwise copy those keys, ranges and defaults, and drift from them
 * the day an effect changes. Here they're held to the simulator by a test
 * (tests/effects.test.mjs): a default given in full draws exactly what
 * leaving the key out draws.
 *
 * Each effect is { name, label, keys }. Each key is
 * { key, kind, label, default?, ... } and the kinds are:
 * - 'color': one color, '#rrggbb' or a white like '2700K'.
 * - 'colors': a list of colors, up to `max`.
 * - 'number': from `min` to `max` in steps of `step`; `unit` if it has one.
 *   `warnAbove`, when present, is where it gets unsafe for some people
 *   (strobe's rate: see docs/EFFECTS.md "strobe").
 * - 'positions': points along a strip, up to `max`, as '40%' or a pixel
 *   number (docs/MESSAGE_FORMAT.md "Positions on a strip").
 * A key with no `default` is the device's own choice (lightning's burst is
 * random). Labels are plain English defaults; a page may show its own.
 *
 * LIGHT_KEYS are the keys every effect takes (brightness, fade), listed once.
 *
 * @example
 * import { LIGHT_EFFECTS } from './js/index.mjs';
 * const flame = LIGHT_EFFECTS.find(e => e.name === 'flame');
 * flame.keys.map(k => k.label);   // ['Hot color', 'Cool color', 'Speed', ...]
 */

const MAX_COLORS = 8;

/** A 0-to-1 level. Steps are thousandths, as a message carries them. */
const level = (key, label, value) =>
  ({ key, kind: 'number', label, min: 0, max: 1, step: 0.001, default: value });

const color = (key, label, value) => ({ key, kind: 'color', label, default: value });

/** The keys every effect takes. */
export const LIGHT_KEYS = deepFreeze([
  level('brightness', 'Brightness', 1),
  { key: 'fade', kind: 'number', label: 'Fade', min: 0, max: 60000, step: 100, unit: 'ms', default: 0 },
]);

/** Every effect, in the order a menu would show them, `off` last. */
export const LIGHT_EFFECTS = deepFreeze([
  { name: 'solid', label: 'Solid', keys: [
    color('color', 'Color', '#ffffff'),
  ] },
  { name: 'stripes', label: 'Stripes', keys: [
    { key: 'colors', kind: 'colors', label: 'Colors', max: MAX_COLORS, default: ['#ffffff'] },
    { key: 'starts', kind: 'positions', label: 'Band starts', max: MAX_COLORS },
    level('blend', 'Blend', 0),
    { key: 'scroll', kind: 'number', label: 'Scroll', min: -1, max: 1, step: 0.001, default: 0 },
  ] },
  { name: 'throb', label: 'Throb', keys: [
    color('color', 'Color', '#ff4500'),
    color('accent', 'Accent', '#000000'),
    level('speed', 'Speed', 0.11),
    level('depth', 'Depth', 0.314),
  ] },
  { name: 'flame', label: 'Flame', keys: [
    color('color', 'Hot color', '#ff7814'),
    color('accent', 'Cool color', '#0a0000'),
    level('speed', 'Speed', 0.1),
    level('scale', 'Flame size', 0.25),
    level('intensity', 'Heat', 0.862),
  ] },
  { name: 'lightning', label: 'Lightning', keys: [
    { key: 'colors', kind: 'colors', label: 'Colors', max: MAX_COLORS, default: ['#ffffff'] },
    color('accent', 'Background', '#000000'),
    level('rate', 'How often', 1),
    { key: 'burst', kind: 'number', label: 'Flashes per burst', min: 1, max: 30, step: 1 },
  ] },
  { name: 'strobe', label: 'Strobe', keys: [
    color('color', 'Color', '#ffffff'),
    color('accent', 'Background', '#000000'),
    { ...level('rate', 'Rate', 0.25), warnAbove: 0.3 },
    level('duty', 'Flash length', 0.1),
  ] },
  { name: 'sparkle', label: 'Sparkle', keys: [
    color('color', 'Sparkle color', '#ffdcb4'),
    color('accent', 'Sky color', '#040108'),
    level('density', 'Density', 0.1),
    level('comets', 'Comets', 0.5),
  ] },
  { name: 'off', label: 'Off', keys: [] },
]);

/** Freezes a value and everything in it, so no page can change the list. */
function deepFreeze (value) {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}
