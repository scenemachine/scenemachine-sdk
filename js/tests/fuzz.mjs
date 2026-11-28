/**
 * fuzz.mjs: random test data for fuzzing the message format.
 *
 * Fuzzing means throwing many random inputs, good and bad, at code to find
 * cases nobody thought to write a test for. The randomness here is seeded:
 * the same seed always gives the same inputs, so any failure can be
 * reproduced exactly from the seed it printed.
 */


/**
 * A small, fast seeded random number generator (mulberry32).
 *
 * @param {number} seed
 * @returns {function(): number} returns numbers in [0, 1)
 */
export function seededRandom (seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KEYS = [
  'effect', 'color', 'colors', 'starts', 'speed', 'fade', 'glow', 'locked',
  'level', 'B', 'x', 'a1', 'seq', 'ack', 'es', 'toName', 'toTags', 'evt',
];
const BAD_KEYS = ['1x', 'a_b', 'thirteenchars', '', 'a b'];
const WORDS = [
  'flame', 'off', 'over-03', 'odd', 'a.b', 'X_9', '12', '0.5', '007', '-0',
  '1e5', '2700k', 'ff3300',
];
const BAD_STRINGS = [
  'a b', 'a&b', 'a=b', 'a+b', 'a,b', '', 'café', '#abc', '50 %', '%',
  '999K', '150%',
];


/**
 * A random flat object: mostly valid values, sometimes not.
 *
 * @param {function(): number} random
 * @returns {Object<string, *>}
 */
export function randomFlat (random) {
  const pick = list => list[Math.floor(random() * list.length)];
  const flat = {};
  const count = 1 + Math.floor(random() * 5);
  for (let i = 0; i < count; i++) {
    const key = random() < 0.03 ? pick(BAD_KEYS) : pick(KEYS);
    flat[key] = random() < 0.25
      ? randomList(random, pick)
      : randomItem(random, pick);
  }
  return flat;
}


/**
 * @param {function(): number} random
 * @param {function(Array): *} pick
 * @returns {*}
 */
function randomItem (random, pick) {
  const r = random();
  if (r < 0.15) return pick(WORDS);
  if (r < 0.25) return randomColor(random);
  if (r < 0.32) return `${1000 + Math.floor(random() * 9001)}K`;
  if (r < 0.40) {
    return `${(random() * 100).toFixed(Math.floor(random() * 4))}%`;
  }
  if (r < 0.48) return random() < 0.5;
  if (r < 0.62) return Math.floor(random() * 100000);
  if (r < 0.72) return (random() - 0.5) * 2000;
  if (r < 0.76) return null;
  if (r < 0.80) return pick([NaN, Infinity, -Infinity, 1e12, -0, 1e21]);
  if (r < 0.86) return pick(BAD_STRINGS);
  if (r < 0.88) return { a: 1 };
  if (r < 0.90) return [[1]];
  if (r < 0.92) return 'a'.repeat(100 + Math.floor(random() * 120));
  return pick(WORDS);
}


/**
 * @param {function(): number} random
 * @param {function(Array): *} pick
 * @returns {Array}
 */
function randomList (random, pick) {
  const length = Math.floor(random() * 6);
  return Array.from({ length }, () => randomItem(random, pick));
}


/**
 * @param {function(): number} random
 * @returns {string} a random '#rrggbb' color
 */
function randomColor (random) {
  const hex = Math.floor(random() * 0xffffff).toString(16);
  return `#${hex.padStart(6, '0')}`;
}
