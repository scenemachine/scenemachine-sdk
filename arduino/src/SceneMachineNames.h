/**
 * SceneMachineNames.h: a made-up name for every board, like
 * `cheerful-coral-ghost`, worked out from its MAC.
 *
 * Why? A board fresh from flashing has no name yet, and its MAC
 * (AA:BB:CC:12:34:56) is hard to read aloud or tell apart in a list. So
 * every board has a nickname from the moment it starts: three words, an
 * adjective, a color, material, place or weather, and a noun: an animal,
 * a fantasy creature or an adventurer. The room setup page shows it, and
 * it's the board's name until the page gives it a real one.
 *
 * Each word stands for one byte of the MAC's last three, the part that's
 * different on every chip a maker sells. So nothing is stored, two boards
 * of the same make never share a nickname, and a nickname reads back to its
 * MAC. js/internal/names.mjs has the same words, and
 * docs/test-vectors/names.json holds both to them.
 */

#pragma once

#include <stdint.h>
#include <stddef.h>

// The longest nickname, without its ending zero: 9 + 8 + 9 letters and
// two hyphens.
#define SM_MAX_NICKNAME 28

/**
 * Writes a board's nickname, with an ending zero.
 *
 * @param mac the board's 6-byte MAC
 * @param out room for SM_MAX_NICKNAME + 1 characters
 */
void sceneMachineNickname(const uint8_t mac[6], char *out);

// One word of a nickname: list 0 the adjectives, 1 the modifiers, 2 the
// nouns, each 256 long. For tests.
const char *sceneMachineNicknameWord(uint8_t list, uint8_t index);
