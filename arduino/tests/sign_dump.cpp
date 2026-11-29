/**
 * sign_dump.cpp: runs SceneMachineSign.cpp's signing on a computer, for
 * sign_test.py. The key is the first argument, as 64 hex digits; each line
 * read is one request, answered with one line:
 *
 *   sign <ctr or -> <message>   the message, signed (with &ctr= if given)
 *   split <text>                sig ctr-or-- body-length
 *   verify <text>               1 if its signature is right, else 0
 *   b64 <hex>                   the bytes in URL-safe base64
 *   unb64 <bytes> <text>        the bytes it reads back as, in hex, or -
 *   hmac <hex text>             the full HMAC-SHA256, in hex (for checking
 *                               host_crypto.cpp itself)
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/SceneMachineSign.h"

void sceneMachineHostHmac(const uint8_t *key, size_t keyLen,
                          const uint8_t *text, size_t len, uint8_t out[32]);


static size_t fromHex(const char *hex, uint8_t *out, size_t most) {
  size_t n = 0;
  while (hex[0] && hex[1] && n < most) {
    unsigned byte;
    sscanf(hex, "%2x", &byte);
    out[n++] = byte;
    hex += 2;
  }
  return n;
}


static void printHex(const uint8_t *bytes, size_t len) {
  for (size_t i = 0; i < len; i++) printf("%02x", bytes[i]);
  printf("\n");
}


int main(int argc, char **argv) {
  uint8_t key[SM_KEY_SIZE] = {0};
  if (argc > 1) fromHex(argv[1], key, SM_KEY_SIZE);
  char line[600];
  while (fgets(line, sizeof(line), stdin)) {
    line[strcspn(line, "\n")] = 0;
    if (strncmp(line, "sign ", 5) == 0) {
      char *ctr = line + 5;
      char *message = strchr(ctr, ' ');
      if (!message) continue;
      *message++ = 0;
      char text[400];
      size_t len = strlen(message);
      memcpy(text, message, len + 1);
      bool withCtr = strcmp(ctr, "-") != 0;
      size_t n = sceneMachineSign(key, text, len, sizeof(text), withCtr,
                                  withCtr ? strtoull(ctr, nullptr, 10) : 0);
      printf("%s\n", n ? text : "-");
    } else if (strncmp(line, "split ", 6) == 0) {
      const char *text = line + 6;
      SceneMachineSigned parts;
      sceneMachineSplitSigned(text, strlen(text), parts);
      printf("%d %s%llu %u\n", parts.hasSig ? 1 : 0,
             parts.hasCtr ? "" : "-",
             parts.hasCtr ? (unsigned long long)parts.ctr : 0ULL,
             (unsigned)parts.bodyLen);
    } else if (strncmp(line, "verify ", 7) == 0) {
      const char *text = line + 7;
      SceneMachineSigned parts;
      sceneMachineSplitSigned(text, strlen(text), parts);
      printf("%d\n", sceneMachineVerify(key, text, parts) ? 1 : 0);
    } else if (strncmp(line, "b64 ", 4) == 0) {
      uint8_t bytes[64];
      size_t len = fromHex(line + 4, bytes, sizeof(bytes));
      char text[100];
      sceneMachineBase64(bytes, len, text);
      printf("%s\n", text);
    } else if (strncmp(line, "unb64 ", 6) == 0) {
      size_t want = strtoul(line + 6, nullptr, 10);
      const char *text = strchr(line + 6, ' ');
      text = text ? text + 1 : "";
      uint8_t bytes[64];
      if (want <= sizeof(bytes) &&
          sceneMachineUnbase64(text, strlen(text), bytes, want)) {
        printHex(bytes, want);
      } else {
        printf("-\n");
      }
    } else if (strncmp(line, "hmac ", 5) == 0) {
      const char *text = line + 5;
      uint8_t out[32];
      sceneMachineHostHmac(key, SM_KEY_SIZE, (const uint8_t *)text,
                           strlen(text), out);
      printHex(out, 32);
    }
    fflush(stdout);
  }
  return 0;
}
