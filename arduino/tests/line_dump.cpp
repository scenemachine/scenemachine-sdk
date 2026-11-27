/**
 * line_dump.cpp: the line parser, built on a computer, for line_test.py.
 *
 * It reads commands on its input, one per line, and answers each with one
 * JSON line on its output:
 * - `read <line>`: what SceneMachineLine made of the line, as
 *   {"ok":true,"values":{...}} or {"ok":false,"error":"TypeError"}. The
 *   error names are the ones wire.json uses.
 * - `number <n>`: how sceneMachineFormatNumber() writes n, as
 *   {"text":"0.333"}, or {"text":null} if it can't.
 *
 * Why print JSON instead of checking here? So this file stays tiny, and the
 * checking happens in Python, which reads wire.json in one line. Nothing
 * here needs Arduino: the parser is plain C++ for exactly this reason.
 *
 * Built and run by line_test.py; there is no need to run it by hand.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/SceneMachineLine.h"


// Keys whose values are always names, never numbers (docs/WIREFORMAT.md).
static bool isNameKey(const char *key) {
  return !strcmp(key, "toName") || !strcmp(key, "toType") ||
         !strcmp(key, "toTags") || !strcmp(key, "evt");
}


// Prints one value or list item: a number bare, anything else quoted.
static void printItem(const SceneMachineValue &item, bool asName) {
  if (!asName && item.isNumber()) {
    printf("%.*s", item.length(), item.text());
  } else {
    printf("\"%.*s\"", item.length(), item.text());
  }
}


static void readCommand(const char *text, size_t len) {
  SceneMachineLine line;
  if (!line.read(text, len)) {
    printf("{\"ok\":false,\"error\":\"%s\"}\n",
           line.problem() == SceneMachineLine::TOO_LONG ? "RangeError"
                                                        : "TypeError");
    return;
  }
  printf("{\"ok\":true,\"values\":{");
  for (uint8_t k = 0; k < line.keys(); k++) {
    char key[SM_MAX_KEY + 1];
    strcpy(key, line.key(k));
    SceneMachineValue value = line[key];
    printf("%s\"%s\":", k ? "," : "", key);
    if (value.count() == 1) {
      printItem(value, isNameKey(key));
    } else {
      printf("[");
      for (uint8_t i = 0; i < value.count(); i++) {
        if (i) printf(",");
        printItem(value.item(i), isNameKey(key));
      }
      printf("]");
    }
  }
  printf("}}\n");
}


int main() {
  static char input[1024];
  while (fgets(input, sizeof(input), stdin)) {
    size_t len = strlen(input);
    if (len > 0 && input[len - 1] == '\n') input[--len] = 0;
    if (strncmp(input, "read ", 5) == 0) {
      readCommand(input + 5, len - 5);
    } else if (strncmp(input, "number ", 7) == 0) {
      char text[24];
      if (sceneMachineFormatNumber(strtod(input + 7, nullptr), text)) {
        printf("{\"text\":\"%s\"}\n", text);
      } else {
        printf("{\"text\":null}\n");
      }
    } else {
      printf("{\"error\":\"unknown command\"}\n");
    }
    fflush(stdout);
  }
  return 0;
}
