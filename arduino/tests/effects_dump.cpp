/**
 * effects_dump.cpp: the effects, built on a computer, for effects_test.py.
 *
 * It reads commands on its input, one per line, and answers `frame` with
 * one JSON line on its output:
 * - `strip <pixels>`: a fresh strip this long, with nothing showing.
 * - `state <ms> <message>`: a state arriving at that time. Answers
 *   {"known":true} or {"known":false} for an unknown effect.
 * - `frame <ms>`: every pixel's color at that time, as
 *   {"pixels":["ff3300",...]}.
 * - `math`: a sample of every function in SceneMachineMath, as
 *   {"sin8_C":[...],...}, so the JavaScript twins can be checked one by
 *   one, not only through the frames.
 *
 * Times are a pretend clock, in milliseconds, like millis(): they can wrap
 * past 4294967295 just as the real one does.
 *
 * Built and run by effects_test.py; there is no need to run it by hand.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/SceneMachineEffects.h"

using namespace SceneMachineMath;


// Prints every function's answers for a spread of inputs, as one line.
static void printMath() {
  printf("{\"sin8_C\":[");
  for (int i = 0; i < 256; i++) printf("%s%d", i ? "," : "", sin8_C(i));
  printf("],\"ease8InOutQuad\":[");
  for (int i = 0; i < 256; i++) {
    printf("%s%d", i ? "," : "", ease8InOutQuad(i));
  }
  // Two-input functions: [a, b, answer], for a and b across 0 to 255.
  const char *names[] = {"scale8", "scale8_video", "qadd8", "qsub8"};
  for (int f = 0; f < 4; f++) {
    printf("],\"%s\":[", names[f]);
    bool first = true;
    for (int a = 0; a < 256; a += 17) {
      for (int b = 0; b < 256; b += 15) {
        int n = f == 0 ? scale8(a, b) : f == 1 ? scale8_video(a, b)
              : f == 2 ? qadd8(a, b) : qsub8(a, b);
        printf("%s[%d,%d,%d]", first ? "" : ",", a, b, n);
        first = false;
      }
    }
  }
  printf("],\"blend8\":[");
  bool first = true;
  for (int a = 0; a < 256; a += 51) {
    for (int b = 0; b < 256; b += 51) {
      for (int t = 0; t < 256; t += 85) {
        printf("%s[%d,%d,%d,%d]", first ? "" : ",", a, b, t, blend8(a, b, t));
        first = false;
      }
    }
  }
  printf("],\"inoise8\":[");
  first = true;
  for (uint32_t x = 0; x < 65536; x += 4099) {
    for (uint32_t y = 0; y < 65536; y += 6151) {
      printf("%s[%u,%u,%d]", first ? "" : ",", x, y, inoise8(x, y));
      first = false;
    }
  }
  printf("],\"beatsin8\":[");
  first = true;
  uint32_t ms = 0;
  for (int i = 0; i < 64; i++) {
    uint16_t bpm = (i * 37) % 300;
    uint8_t low = (i * 11) % 90, high = 255 - (i * 7) % 100;
    uint8_t phase = (i * 29) & 0xFF;
    printf("%s[%u,%u,%u,%u,%u,%u]", first ? "" : ",", bpm, low, high, ms,
           phase, beatsin8(bpm, low, high, ms, 0, phase));
    first = false;
    ms = ms * 3 + 12345;   // spreads out, past where the clock wraps
  }
  printf("],\"hash32\":[");
  uint32_t x = 0;
  for (int i = 0; i < 64; i++) {
    printf("%s[%u,%u]", i ? "," : "", x, hash32(x));
    x = x * 7 + 977;       // small numbers, then big ones
  }
  printf("],\"random3\":[");
  for (int i = 0; i < 64; i++) {
    uint32_t a = i * 2654435761U, b = i % 7, c = i % 9;
    printf("%s[%u,%u,%u,%u]", i ? "," : "", a, b, c, random3(a, b, c));
  }
  printf("]}\n");
}


int main() {
  SceneMachineLayers layers;
  unsigned pixels = 1;
  char line[512];
  while (fgets(line, sizeof(line), stdin)) {
    line[strcspn(line, "\r\n")] = 0;
    if (strncmp(line, "strip ", 6) == 0) {
      layers = SceneMachineLayers();
      pixels = strtoul(line + 6, nullptr, 10);
    } else if (strncmp(line, "state ", 6) == 0) {
      char *rest;
      uint32_t ms = strtoul(line + 6, &rest, 10);
      const char *text = rest + 1;
      SceneMachineMessage message;
      bool known = message.read(text, strlen(text)) &&
                   layers.setState(message, ms);
      printf("{\"known\":%s}\n", known ? "true" : "false");
    } else if (strcmp(line, "math") == 0) {
      printMath();
    } else if (strncmp(line, "frame ", 6) == 0) {
      uint32_t ms = strtoul(line + 6, nullptr, 10);
      printf("{\"pixels\":[");
      for (unsigned i = 0; i < pixels; i++) {
        SceneMachineColor c = layers.draw(ms, i, pixels);
        printf("%s\"%02x%02x%02x\"", i ? "," : "", c.r, c.g, c.b);
      }
      printf("]}\n");
    }
    fflush(stdout);
  }
  return 0;
}
