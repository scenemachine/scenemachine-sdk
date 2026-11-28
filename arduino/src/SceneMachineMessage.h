/**
 * SceneMachineMessage.h: reads one message.
 *
 * Everything between a web page and a device is a message: a short piece of
 * text, like `seq=1042&toTags=odd&color=ff3300&effect=flame`
 * (docs/MESSAGE_FORMAT.md). A few words:
 * - Message: key=value parts joined by &, at most 195 characters.
 * - Key: the name before the =, like `effect`: a letter, then letters or
 *   digits, at most 12 in all.
 * - Value: what comes after the =, like `flame`. A value with commas is a
 *   list (`colors=ff0000,0000ff`), and a single value is a one-item list.
 *
 * SceneMachineMessage checks a message against every rule of the format,
 * and then hands out its values. SceneMachineValue is one of those values,
 * and turns into whatever the sketch needs:
 *
 *   bool lit = message["lit"];        // 1 is true; 0 or missing is false
 *   int glow = message["glow"];       // missing is 0
 *   float level = message["level"];
 *   const char *effect = message["effect"];   // missing is ""
 *
 * Why so strict, when a sloppier reader would usually get the gist? Because
 * the JavaScript side and every device have to agree on exactly what a
 * message means, letter for letter. Both are tested against the same table of
 * examples (docs/test-vectors/messages.json); this file passes it with
 * arduino/tests/message_test.py, run on a computer.
 *
 * And why no String, no new and no malloc? So it fits a board with very
 * little memory, down to an AVR Nano's 2 KB. A message lives in one fixed
 * buffer, and a value is only a pointer into it, converted when asked. The
 * same goes for this file needing nothing from Arduino: that's what lets
 * the tests build it on a computer.
 */

#pragma once

#include <stddef.h>
#include <stdint.h>

// The longest message: one ESP-NOW payload, as in js/internal/message.mjs.
#define SM_MAX_MESSAGE 195

// The longest key.
#define SM_MAX_KEY 12


/**
 * One value from a message, or a missing one. It points into its message,
 * so it is good only while that message is.
 */
class SceneMachineValue {
 public:
  SceneMachineValue() {}
  SceneMachineValue(const char *text, uint8_t len) : text_(text), len_(len) {}

  // Whether the message had this key at all.
  bool exists() const { return text_ != nullptr; }

  // The value as written, or "" if missing. The whole value ends with a
  // zero, so it can be printed; a list's item() doesn't.
  const char *text() const { return text_ ? text_ : ""; }

  // How many characters the value has.
  uint8_t length() const { return len_; }

  // Whether the value is exactly this word: `if (message["effect"].is("off"))`.
  bool is(const char *word) const;

  // Whether it's a number written the way the format writes numbers.
  bool isNumber() const;

  // 1 (or any number but 0) is true; 0, a word, or missing is false.
  bool toBool() const;

  // The number, or 0 if it isn't one. Decimals are cut off.
  long toInt() const;

  // The number, or 0 if it isn't one.
  float toFloat() const;

  /**
   * A whole number from 0 to 999,999,999,999, like a `seq`.
   *
   * @returns false if it isn't one
   */
  bool toCounter(uint64_t &out) const;

  /**
   * A color written rrggbb, as 0xRRGGBB.
   *
   * @returns false if it isn't one
   */
  bool toColor(uint32_t &out) const;

  // How many items its list has: 1 for a single value, 0 if missing.
  uint8_t count() const;

  // One item of its list, counting from 0; missing past the end.
  SceneMachineValue item(uint8_t index) const;

  /**
   * Turns into whatever it's assigned to: `bool lit = message["lit"];`.
   * Booleans use toBool(), whole numbers toInt(), and decimals toFloat().
   */
  template <typename T>
  operator T() const {
    T out;
    read(out);
    return out;
  }

 private:
  void read(bool &out) const { out = toBool(); }
  void read(float &out) const { out = toFloat(); }
  void read(double &out) const { out = toFloat(); }
  void read(const char *&out) const { out = text(); }
  template <typename T>
  void read(T &out) const { out = (T)toInt(); }

  const char *text_ = nullptr;
  uint8_t len_ = 0;
};


/**
 * One message, checked and ready to read.
 *
 * @example
 * SceneMachineMessage message;
 * if (message.read("seq=7&lit=1", 11)) {
 *   bool lit = message["lit"];
 * }
 */
class SceneMachineMessage {
 public:
  // Why a message was refused, matching the errors in messages.json.
  enum Problem {
    NO_PROBLEM,
    MALFORMED,    // breaks a rule of the format (a TypeError in JS)
    TOO_LONG,     // over 195 characters (a RangeError in JS)
  };

  /**
   * Copies a message in and checks it. On a problem it reads as empty.
   *
   * @param text the message, without its newline; it needn't end with a zero
   * @returns true if it follows every rule
   */
  bool read(const char *text, size_t len);

  // Why the last read() failed, or NO_PROBLEM.
  Problem problem() const { return problem_; }

  // A key's value, or a missing value if the message hasn't got it.
  SceneMachineValue operator[](const char *key) const;

  // Whether the message has a key.
  bool has(const char *key) const { return (*this)[key].exists(); }

  // How many keys the message has.
  uint8_t keys() const;

  // The key at a position, counting from 0, or "" past the end.
  const char *key(uint8_t index) const;

  // Clears the message, as if nothing had been read.
  void clear();

 private:
  bool check(size_t len);

  // The message, with each & turned into a zero, so every part, and so every
  // whole value, ends with a zero of its own.
  char text_[SM_MAX_MESSAGE + 1] = {0};
  uint8_t len_ = 0;
  Problem problem_ = NO_PROBLEM;
};


/**
 * Writes a number the way the format does: at most 3 decimals, no
 * trailing zeros, no exponent, and never -0. Numbers a trillion or more
 * either way don't fit the format.
 *
 * @param out at least 24 bytes
 * @returns false if the number can't be written (too big, or not a number)
 */
bool sceneMachineFormatNumber(double n, char *out);


/**
 * Whether text follows the string rule for names, tags and words: only
 * letters, digits, `.`, `_` and `-`, and not empty.
 */
bool sceneMachineIsWord(const char *text, size_t len);
