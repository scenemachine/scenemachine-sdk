/**
 * names.test.mjs: tests for js/internal/names.mjs, the boards' nicknames.
 *
 * The word lists must be the Arduino library's, word for word and in the
 * same order, or a board and the page would call it different things. The
 * shared table (docs/test-vectors/names.json) holds both to them, and
 * arduino/tests/names_test.py checks the C++ side.
 */
import { test } from './runner.mjs';
import {
  ADJECTIVES, MODIFIERS, NOUNS, nicknameFor,
} from '../internal/names.mjs';
import table from '../../docs/test-vectors/names.json' with {
  type: 'json',
};

test('names: the lists are the shared table\'s', assert => {
  assert.deepEqual([...ADJECTIVES], table.adjectives);
  assert.deepEqual([...MODIFIERS], table.modifiers);
  assert.deepEqual([...NOUNS], table.nouns);
});

test('names: 256 short words each, none in two lists', assert => {
  const all = [...ADJECTIVES, ...MODIFIERS, ...NOUNS];
  for (const list of [ADJECTIVES, MODIFIERS, NOUNS]) {
    assert.equal(list.length, 256);
  }
  assert.equal(new Set(all).size, all.length, 'a word is in two places');
  for (const word of all) {
    assert.ok(/^[a-z]{2,9}$/.test(word), `"${word}" isn't 2 to 9 letters`);
  }
});

for (const { mac, nickname } of table.examples) {
  test(`names: ${mac} is ${nickname}`, assert => {
    assert.equal(nicknameFor(mac), nickname);
    assert.equal(nicknameFor(mac.toLowerCase()), nickname);
  });
}

test('names: only a MAC has one', assert => {
  for (const bad of ['', 'AA:BB:CC:DD:EE', 'AA-BB-CC-DD-EE-FF', 42, null,
    'AA:BB:CC:DD:EE:GG']) {
    assert.throws(() => nicknameFor(bad), TypeError, String(bad));
  }
});
