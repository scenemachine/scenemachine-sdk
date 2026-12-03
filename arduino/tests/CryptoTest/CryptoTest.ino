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
 * It also checks a firmware publisher's signature (ECDSA P-256,
 * SceneMachineUpdate.h): a good one passes, and the same with the image's
 * version changed, or the signature's last byte, fails. Made once with a
 * throwaway key (arduino/tools/sign_image.py's own functions), whose private
 * half was deleted; only its public half is here.
 *
 * Lines it prints:
 *   sign ok|FAIL <what>     the signature checks
 *   fw ok|FAIL <what>       the firmware signature checks
 *   pk <public key>         this board's public key
 *   lock <hex>              the locking key, given a peer's public key
 */

#include <SceneMachine.h>

// A key for the tests only, never a room's: the bytes 1 to 32.
uint8_t key[SM_KEY_SIZE];

// The throwaway publisher key's public half, a statement it signed, and
// the signature.
const uint8_t TEST_PUBLISHER[65] = {
  0x04, 0x8a, 0xcf, 0x7b, 0xce, 0x43, 0xe8, 0x4c, 0xbf, 0xa1, 0x2f, 0x0c, 0x51,
  0x2a, 0x8f, 0xc3, 0x42, 0xa1, 0xf4, 0xeb, 0x18, 0xf6, 0x00, 0x1e, 0x74, 0x25,
  0x3f, 0x5d, 0x46, 0x7e, 0x53, 0xc4, 0x05, 0x61, 0xbb, 0x59, 0x86, 0x90, 0x7f,
  0x4e, 0xfa, 0x6d, 0x93, 0xae, 0x6b, 0x80, 0xcb, 0x1d, 0x88, 0xf8, 0xf7, 0xb0,
  0xcb, 0x54, 0x67, 0x72, 0xa5, 0xe3, 0x52, 0x49, 0x48, 0x86, 0x00, 0x71, 0xb7
};
const char TEST_STATEMENT[] = "sm-fw|hello-leds|esp32c3|1.2.3|1000|"
                              "RPg1RJSlugO6F5Ko0-nFNMR6kYGYD956P0SwbvKufH8";
const char TEST_SIGNATURE[] = "M35LgdxRsfrl_bfzammz887aUBAXd0u8zjpN4MvPoxQZk1wP"
                              "zR4-R3pO6oy1rt5vn8xBD_0fHAKFcwqK4McLIA";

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


// Checks one firmware signature, expecting it to pass or not.
void checkFirmware(const char *what, const char *statement, bool flipLast,
                   bool shouldPass) {
  uint8_t sig[64];
  bool read = sceneMachineUnbase64(TEST_SIGNATURE, strlen(TEST_SIGNATURE),
                                   sig, 64);
  if (flipLast) sig[63] ^= 1;
  uint32_t began = millis();
  bool passed = read && sceneMachineVerifySignature(
      TEST_PUBLISHER, statement, strlen(statement), sig);
  Serial.printf("fw %s %s (%lu ms)\n", passed == shouldPass ? "ok" : "FAIL",
                what, (unsigned long)(millis() - began));
}


void report() {
  checkFirmware("good signature", TEST_STATEMENT, false, true);
  checkFirmware("another version", "sm-fw|hello-leds|esp32c3|1.2.4|1000|"
                "RPg1RJSlugO6F5Ko0-nFNMR6kYGYD956P0SwbvKufH8", false, false);
  checkFirmware("signature changed", TEST_STATEMENT, true, false);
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
