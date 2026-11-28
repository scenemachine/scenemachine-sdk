/**
 * SceneMachineMessage.cpp: the rules of the message format, checked one
 * character at a time (docs/MESSAGE_FORMAT.md, "The rules of fromMessage()").
 */

#include "SceneMachineMessage.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

// The longest number text worth converting; longer isn't a number.
#define SM_MAX_NUMBER 24


static bool isLetter(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}


static bool isDigit(char c) { return c >= '0' && c <= '9'; }


static bool isHex(char c) {
  return isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}


static bool isWordChar(char c) {
  return isLetter(c) || isDigit(c) || c == '.' || c == '_' || c == '-';
}


// The characters a message may have: words, the separators, and %.
static bool isLineChar(char c) {
  return isWordChar(c) || c == '=' || c == '&' || c == ',' || c == '%';
}


/**
 * Whether text is a number as the format writes it: an optional -, then 0
 * or digits not starting with 0, then optionally a point and digits not
 * ending in 0. Never -0.
 */
static bool isCanonicalNumber(const char *text, size_t len) {
  size_t i = 0;
  if (i < len && text[i] == '-') i++;
  size_t intStart = i;
  while (i < len && isDigit(text[i])) i++;
  size_t intLen = i - intStart;
  if (intLen == 0) return false;
  if (intLen > 1 && text[intStart] == '0') return false;
  if (i < len) {
    if (text[i] != '.') return false;
    i++;
    size_t fracStart = i;
    while (i < len && isDigit(text[i])) i++;
    if (i == fracStart || i != len || text[i - 1] == '0') return false;
  }
  // -0 is refused; -0.5 is fine.
  if (text[0] == '-' && intLen == 1 && text[1] == '0' && len == 2) {
    return false;
  }
  return true;
}


bool sceneMachineIsWord(const char *text, size_t len) {
  if (len == 0) return false;
  for (size_t i = 0; i < len; i++) {
    if (!isWordChar(text[i])) return false;
  }
  return true;
}


bool SceneMachineValue::is(const char *word) const {
  return text_ && strlen(word) == len_ && strncmp(text_, word, len_) == 0;
}


bool SceneMachineValue::isNumber() const {
  return text_ && isCanonicalNumber(text_, len_);
}


bool SceneMachineValue::toBool() const {
  return isNumber() && toFloat() != 0;
}


long SceneMachineValue::toInt() const {
  if (!isNumber() || len_ >= SM_MAX_NUMBER) return 0;
  char copy[SM_MAX_NUMBER];
  memcpy(copy, text_, len_);
  copy[len_] = 0;
  return strtol(copy, nullptr, 10);    // stops at the point, if any
}


float SceneMachineValue::toFloat() const {
  if (!isNumber() || len_ >= SM_MAX_NUMBER) return 0;
  // A list item doesn't end with a zero, so convert a copy that does.
  char copy[SM_MAX_NUMBER];
  memcpy(copy, text_, len_);
  copy[len_] = 0;
  return (float)strtod(copy, nullptr);
}


bool SceneMachineValue::toCounter(uint64_t &out) const {
  if (!text_ || len_ == 0 || len_ > 12) return false;
  if (len_ > 1 && text_[0] == '0') return false;
  uint64_t n = 0;
  for (uint8_t i = 0; i < len_; i++) {
    if (!isDigit(text_[i])) return false;
    n = n * 10 + (text_[i] - '0');
  }
  out = n;
  return true;
}


bool SceneMachineValue::toColor(uint32_t &out) const {
  if (!text_ || len_ != 6) return false;
  uint32_t n = 0;
  for (uint8_t i = 0; i < 6; i++) {
    char c = text_[i];
    if (!isHex(c)) return false;
    int digit = isDigit(c) ? c - '0' : (c | 0x20) - 'a' + 10;
    n = (n << 4) | digit;
  }
  out = n;
  return true;
}


uint8_t SceneMachineValue::count() const {
  if (!text_) return 0;
  uint8_t n = 1;
  for (uint8_t i = 0; i < len_; i++) {
    if (text_[i] == ',') n++;
  }
  return n;
}


SceneMachineValue SceneMachineValue::item(uint8_t index) const {
  if (!text_) return SceneMachineValue();
  uint8_t start = 0;
  for (uint8_t i = 0; i <= len_; i++) {
    if (i == len_ || text_[i] == ',') {
      if (index == 0) return SceneMachineValue(text_ + start, i - start);
      index--;
      start = i + 1;
    }
  }
  return SceneMachineValue();
}


bool SceneMachineMessage::read(const char *text, size_t len) {
  clear();
  if (len > SM_MAX_MESSAGE) {
    problem_ = TOO_LONG;
    return false;
  }
  memcpy(text_, text, len);
  text_[len] = 0;
  if (!check(len)) {
    clear();
    problem_ = MALFORMED;
    return false;
  }
  len_ = len;
  return true;
}


void SceneMachineMessage::clear() {
  text_[0] = 0;
  len_ = 0;
  problem_ = NO_PROBLEM;
}


/**
 * Checks the message in text_ against every rule, turning each & into a zero
 * as it goes.
 */
bool SceneMachineMessage::check(size_t len) {
  if (len == 0) return false;
  for (size_t i = 0; i < len; i++) {
    if (!isLineChar(text_[i])) return false;
  }
  size_t start = 0;
  while (start <= len) {
    size_t end = start;
    while (end < len && text_[end] != '&') end++;
    text_[end] = 0;

    // The key: a letter, then letters or digits, up to 12.
    const char *part = text_ + start;
    const char *eq = (const char *)memchr(part, '=', end - start);
    if (!eq) return false;
    size_t keyLen = eq - part;
    if (keyLen == 0 || keyLen > SM_MAX_KEY || !isLetter(part[0])) return false;
    for (size_t i = 1; i < keyLen; i++) {
      if (!isLetter(part[i]) && !isDigit(part[i])) return false;
    }

    // The value: not empty, no second =, no empty list item.
    const char *value = eq + 1;
    size_t valueLen = text_ + end - value;
    if (valueLen == 0 || memchr(value, '=', valueLen)) return false;
    if (value[0] == ',' || value[valueLen - 1] == ',') return false;
    for (size_t i = 1; i < valueLen; i++) {
      if (value[i] == ',' && value[i - 1] == ',') return false;
    }

    // No key twice: compare with every part before this one.
    for (size_t at = 0; at < start;) {
      size_t otherLen = strchr(text_ + at, '=') - (text_ + at);
      if (otherLen == keyLen && strncmp(text_ + at, part, keyLen) == 0) {
        return false;
      }
      at += strlen(text_ + at) + 1;
    }
    start = end + 1;
  }
  return true;
}


SceneMachineValue SceneMachineMessage::operator[](const char *key) const {
  size_t keyLen = strlen(key);
  for (size_t at = 0; at < len_;) {
    const char *part = text_ + at;
    size_t partLen = strlen(part);
    if (partLen > keyLen && part[keyLen] == '=' &&
        strncmp(part, key, keyLen) == 0) {
      return SceneMachineValue(part + keyLen + 1, partLen - keyLen - 1);
    }
    at += partLen + 1;
  }
  return SceneMachineValue();
}


uint8_t SceneMachineMessage::keys() const {
  if (len_ == 0) return 0;
  uint8_t n = 1;
  for (uint8_t i = 0; i < len_; i++) {
    if (text_[i] == 0) n++;
  }
  return n;
}


const char *SceneMachineMessage::key(uint8_t index) const {
  // Keys aren't zero-ended (an = follows), so copy the one asked for.
  static char found[SM_MAX_KEY + 1];
  found[0] = 0;
  for (size_t at = 0; at < len_; index--) {
    const char *part = text_ + at;
    if (index == 0) {
      size_t keyLen = strchr(part, '=') - part;
      memcpy(found, part, keyLen);
      found[keyLen] = 0;
      break;
    }
    at += strlen(part) + 1;
  }
  return found;
}


bool sceneMachineFormatNumber(double n, char *out) {
  if (!(n > -1e12 && n < 1e12)) return false;   // also refuses NaN
  // Round to thousandths as a whole number, away from zero at .5, the way
  // JavaScript's toFixed(3) does for the numbers pages send.
  double scaled = n * 1000;
  int64_t thousandths = (int64_t)(scaled < 0 ? scaled - 0.5 : scaled + 0.5);
  bool negative = thousandths < 0;
  uint64_t magnitude = negative ? -thousandths : thousandths;
  uint64_t whole = magnitude / 1000;
  unsigned fraction = magnitude % 1000;

  char digits[24];
  int d = 0;
  do {
    digits[d++] = '0' + whole % 10;
    whole /= 10;
  } while (whole > 0);

  int o = 0;
  // No -0: a tiny negative has already rounded to 0, which isn't negative.
  if (negative) out[o++] = '-';
  while (d > 0) out[o++] = digits[--d];
  if (fraction != 0) {
    out[o++] = '.';
    out[o++] = '0' + fraction / 100;
    out[o++] = '0' + fraction / 10 % 10;
    out[o++] = '0' + fraction % 10;
    while (out[o - 1] == '0') o--;
  }
  out[o] = 0;
  return true;
}
