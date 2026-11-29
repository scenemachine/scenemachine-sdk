/*
 * CryptoTest: a test tool that checks a board's signing and key exchange
 * (docs/SECURITY.md, level 2), for crypto_test.py.
 *
 * The ESP32 signs with mbedTLS and the ESP8266 with BearSSL, and a room
 * has both, so they have to give the same answers to the very byte. At
 * start, it checks two signatures against the ones Python works out
 * (sign_test.py has the same messages and key), then makes a key-exchange
 * key pair and prints its public key. crypto_test.py gives each of two
 * boards the other's public key (`peer <key>`), and checks they both come
 * to the same locking key: the step pairing depends on, between the two
 * libraries.
 *
 * Lines it prints:
 *   sign ok|FAIL <what>     the signature checks
 *   pk <public key>         this board's public key
 *   lock <hex>              the locking key, given a peer's public key
 */

#include <SceneMachine.h>

// A key for the tests only, never a room's: the bytes 1 to 32.
uint8_t key[SM_KEY_SIZE];

SceneMachineKeyExchange exchange;
char publicKey[SM_PUBLIC_KEY_CHARS + 1];
char line[100];
size_t lineLen = 0;


// Signs a message and compares it with what Python worked out.
void checkSign(const char *message, bool withCtr, uint64_t ctr,
               const char *want) {
  char text[300];
  strcpy(text, message);
  size_t n = sceneMachineSign(key, text, strlen(text), sizeof(text), withCtr,
                              ctr);
  SceneMachineSigned parts;
  sceneMachineSplitSigned(text, n, parts);
  bool ok = n > 0 && strcmp(text, want) == 0 &&
            sceneMachineVerify(key, text, parts);
  Serial.printf("sign %s %s\n", ok ? "ok" : "FAIL", text);
}


void report() {
  checkSign("seq=1043&toName=vault-lock&locked=1", false, 0,
            "seq=1043&toName=vault-lock&locked=1&sig=f4Xe2J8m");
  checkSign("cfg=1&keep=1&pixels=371", true, 5122,
            "cfg=1&keep=1&pixels=371&ctr=5122&sig=luahoArc");
  Serial.printf("pk %s\n", publicKey);
}


void setup() {
  Serial.begin(115200);
  for (int i = 0; i < SM_KEY_SIZE; i++) key[i] = i + 1;
  if (!exchange.start(publicKey)) strcpy(publicKey, "FAIL");
  delay(500);
  report();
}


void loop() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (lineLen < sizeof(line) - 1) line[lineLen++] = c;
      continue;
    }
    line[lineLen] = 0;
    lineLen = 0;
    if (strcmp(line, "report") == 0) {
      report();
    } else if (strncmp(line, "peer ", 5) == 0) {
      uint8_t lock[SM_KEY_SIZE];
      if (exchange.lockKey(line + 5, strlen(line + 5), lock)) {
        Serial.print("lock ");
        for (uint8_t byte : lock) Serial.printf("%02x", byte);
        Serial.println();
      } else {
        Serial.println("lock FAIL");
      }
    }
  }
}
