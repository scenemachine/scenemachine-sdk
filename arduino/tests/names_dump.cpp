/**
 * names_dump.cpp: prints the nickname words and some nicknames as JSON, for
 * names_test.py. Each line read is a MAC, as 12 hex digits.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/SceneMachineNames.h"


int main() {
  printf("{\"lists\":[");
  for (int list = 0; list < 3; list++) {
    printf(list ? ",[" : "[");
    for (int i = 0; i < 256; i++) {
      printf(i ? ",\"%s\"" : "\"%s\"", sceneMachineNicknameWord(list, i));
    }
    printf("]");
  }
  printf("],\"nicknames\":[");
  char line[32];
  bool first = true;
  while (fgets(line, sizeof(line), stdin)) {
    uint8_t mac[6];
    for (int i = 0; i < 6; i++) {
      char byte[3] = {line[i * 2], line[i * 2 + 1], 0};
      mac[i] = (uint8_t)strtol(byte, nullptr, 16);
    }
    char nickname[SM_MAX_NICKNAME + 1];
    sceneMachineNickname(mac, nickname);
    printf(first ? "\"%s\"" : ",\"%s\"", nickname);
    first = false;
  }
  printf("]}\n");
  return 0;
}
