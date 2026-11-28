/**
 * EffectTools.cpp: reading a state's settings, for every effect; and the
 * colors a message can name, `rrggbb` or a white like `2700k`.
 */

#include "EffectTools.h"

// Whites at every 500 K from 1000 K to 10000 K, as red, green and blue
// (Tanner Helland's fit to the colors of a glowing black body). Between
// two, the colors are mixed.
static const uint8_t KELVIN[19][3] = {
  {255,  68,   0}, {255, 108,   0}, {255, 137,  14}, {255, 159,  70},
  {255, 177, 110}, {255, 193, 141}, {255, 206, 166}, {255, 218, 187},
  {255, 228, 206}, {255, 237, 222}, {255, 246, 237}, {255, 254, 250},
  {243, 242, 255}, {230, 235, 255}, {221, 230, 255}, {215, 226, 255},
  {210, 223, 255}, {205, 220, 255}, {202, 218, 255},
};


bool sceneMachineReadColor(const SceneMachineValue &value,
                           SceneMachineColor &out) {
  uint32_t rgb;
  if (value.toColor(rgb)) {
    out = SceneMachineColor::fromHex(rgb);
    return true;
  }
  // A white: digits, then k.
  const char *t = value.text();
  uint8_t len = value.length();
  if (len < 5 || len > 6 || t[len - 1] != 'k') return false;
  uint16_t kelvin = 0;
  for (uint8_t i = 0; i < len - 1; i++) {
    if (t[i] < '0' || t[i] > '9') return false;
    kelvin = kelvin * 10 + (t[i] - '0');
  }
  if (kelvin < 1000 || kelvin > 10000) return false;
  out = sceneMachineKelvinToRgb(kelvin);
  return true;
}


SceneMachineColor sceneMachineKelvinToRgb(uint16_t kelvin) {
  if (kelvin < 1000) kelvin = 1000;
  if (kelvin > 10000) kelvin = 10000;
  uint16_t step = (kelvin - 1000) / 500;
  uint16_t into = (kelvin - 1000) % 500;
  if (step == 18) return SceneMachineColor(KELVIN[18][0], KELVIN[18][1],
                                           KELVIN[18][2]);
  const uint8_t *a = KELVIN[step];
  const uint8_t *b = KELVIN[step + 1];
  uint8_t c[3];
  for (int i = 0; i < 3; i++) {
    c[i] = ((uint32_t)a[i] * (500 - into) + (uint32_t)b[i] * into) / 500;
  }
  return SceneMachineColor(c[0], c[1], c[2]);
}


namespace SceneMachineEffectTools {

bool readThousandths(const SceneMachineValue &value, long &out) {
  if (!value.isNumber()) return false;
  const char *t = value.text();
  bool negative = *t == '-';
  if (negative) t++;
  // Whole numbers past a million are held there: far past any level, and
  // never too big for a long.
  long whole = 0;
  while (*t >= '0' && *t <= '9') {
    whole = whole * 10 + (*t++ - '0');
    if (whole > 1000000) whole = 1000000;
  }
  long part = 0;
  int digits = 0;
  if (*t == '.') {
    t++;
    while (*t >= '0' && *t <= '9' && digits < 3) {
      part = part * 10 + (*t++ - '0');
      digits++;
    }
  }
  while (digits++ < 3) part *= 10;
  out = whole * 1000 + part;
  if (negative) out = -out;
  return true;
}


uint8_t readLevel(const SceneMachineMessage &state, const char *key,
                  uint8_t max, uint8_t fallback) {
  long n;
  if (!readThousandths(state[key], n)) return fallback;
  if (n < 0) n = 0;
  if (n > 1000) n = 1000;
  return (n * max + 500) / 1000;
}


long readMilli(const SceneMachineMessage &state, const char *key, long low,
               long high, long fallback) {
  long n;
  if (!readThousandths(state[key], n)) return fallback;
  if (n < low) n = low;
  if (n > high) n = high;
  return n;
}


SceneMachineColor readColor(const SceneMachineMessage &state,
                            const char *key, SceneMachineColor fallback) {
  SceneMachineColor c;
  if (sceneMachineReadColor(state[key], c)) return c;
  return fallback;
}


void readColors(const SceneMachineMessage &state, SceneMachineEffect &e) {
  SceneMachineValue list = state["colors"];
  uint8_t n = list.count();
  if (n > SM_MAX_COLORS) n = SM_MAX_COLORS;
  for (uint8_t i = 0; i < n; i++) {
    if (!sceneMachineReadColor(list.item(i), e.colors[i])) {
      e.colors[i] = BLACK;
    }
  }
  e.colorCount = n;
}

}  // namespace SceneMachineEffectTools
