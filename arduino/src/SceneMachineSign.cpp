/**
 * SceneMachineSign.cpp: signatures, counters and the key exchange (see
 * SceneMachineSign.h).
 */

#include "SceneMachineSign.h"

#include <string.h>

#if defined(ESP32)
#include <esp_random.h>
#include <mbedtls/md.h>
#include <mbedtls/sha256.h>
#elif defined(ESP8266)
#include <Arduino.h>
#include <bearssl/bearssl.h>
#else
// On a computer, for the tests (arduino/tests/sign_test.py): HMAC and
// SHA-256 come from arduino/tests/host_crypto.cpp, and there's no key
// exchange.
#include <stdlib.h>
void sceneMachineHostHmac(const uint8_t *key, size_t keyLen,
                          const uint8_t *text, size_t len, uint8_t out[32]);
void sceneMachineHostSha256(const uint8_t *data, size_t len, uint8_t out[32]);
#endif

static const char BASE64[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

// How many bytes of the HMAC a signature keeps.
static const size_t SIG_BYTES = 6;


size_t sceneMachineBase64(const uint8_t *bytes, size_t len, char *out) {
  size_t n = 0;
  uint32_t bits = 0;
  int have = 0;
  for (size_t i = 0; i < len; i++) {
    bits = (bits << 8) | bytes[i];
    have += 8;
    while (have >= 6) {
      have -= 6;
      out[n++] = BASE64[(bits >> have) & 63];
    }
  }
  if (have > 0) out[n++] = BASE64[(bits << (6 - have)) & 63];
  out[n] = 0;
  return n;
}


bool sceneMachineUnbase64(const char *text, size_t textLen, uint8_t *out,
                          size_t len) {
  if (textLen != (len * 8 + 5) / 6) return false;
  uint32_t bits = 0;
  int have = 0;
  size_t n = 0;
  for (size_t i = 0; i < textLen; i++) {
    const char *at = strchr(BASE64, text[i]);
    if (!at || !text[i]) return false;
    bits = (bits << 6) | (uint32_t)(at - BASE64);
    have += 6;
    if (have >= 8) {
      have -= 8;
      if (n < len) out[n++] = (bits >> have) & 0xFF;
    }
  }
  return n == len;
}


void sceneMachineRandomBytes(uint8_t *out, size_t len) {
#if defined(ESP32)
  esp_fill_random(out, len);
#elif defined(ESP8266)
  ESP.random(out, len);
#else
  for (size_t i = 0; i < len; i++) out[i] = rand() & 0xFF;
#endif
}


uint32_t sceneMachineRandom() {
  uint32_t n;
  sceneMachineRandomBytes((uint8_t *)&n, sizeof(n));
  return n;
}


// HMAC-SHA256 of text with the key.
static void hmac(const uint8_t key[SM_KEY_SIZE], const char *text,
                 size_t len, uint8_t out[32]) {
#if defined(ESP32)
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), key,
                  SM_KEY_SIZE, (const unsigned char *)text, len, out);
#elif defined(ESP8266)
  br_hmac_key_context keyContext;
  br_hmac_context context;
  br_hmac_key_init(&keyContext, &br_sha256_vtable, key, SM_KEY_SIZE);
  br_hmac_init(&context, &keyContext, 0);
  br_hmac_update(&context, text, len);
  br_hmac_out(&context, out);
#else
  sceneMachineHostHmac(key, SM_KEY_SIZE, (const uint8_t *)text, len, out);
#endif
}


// SHA-256 of a secret followed by a label.
static void sha256(const uint8_t *secret, size_t len, const char *label,
                   uint8_t out[32]) {
#if defined(ESP32)
  mbedtls_sha256_context sha;
  mbedtls_sha256_init(&sha);
  mbedtls_sha256_starts(&sha, 0);
  mbedtls_sha256_update(&sha, secret, len);
  mbedtls_sha256_update(&sha, (const unsigned char *)label, strlen(label));
  mbedtls_sha256_finish(&sha, out);
  mbedtls_sha256_free(&sha);
#elif defined(ESP8266)
  br_sha256_context sha;
  br_sha256_init(&sha);
  br_sha256_update(&sha, secret, len);
  br_sha256_update(&sha, label, strlen(label));
  br_sha256_out(&sha, out);
#else
  uint8_t joined[64 + 16];
  size_t labelLen = strlen(label);
  if (len > 64) len = 64;
  if (labelLen > 16) labelLen = 16;
  memcpy(joined, secret, len);
  memcpy(joined + len, label, labelLen);
  sceneMachineHostSha256(joined, len + labelLen, out);
#endif
}


/**
 * Works out the tag for text, as 8 characters.
 */
static void tagOf(const uint8_t key[SM_KEY_SIZE], const char *text,
                  size_t len, char out[SM_SIG_CHARS + 1]) {
  uint8_t full[32];
  hmac(key, text, len, full);
  sceneMachineBase64(full, SIG_BYTES, out);
}


void sceneMachineSplitSigned(const char *text, size_t len,
                             SceneMachineSigned &out) {
  out = SceneMachineSigned();
  out.bodyLen = len;
  out.signedLen = len;
  const size_t sigPart = 5 + SM_SIG_CHARS;   // "&sig=" and the tag
  if (len <= sigPart ||
      strncmp(text + len - sigPart, "&sig=", 5) != 0) {
    return;
  }
  out.hasSig = true;
  out.signedLen = len - sigPart;
  out.bodyLen = out.signedLen;

  // "&ctr=" and its digits, just before.
  size_t i = out.signedLen;
  while (i > 0 && text[i - 1] >= '0' && text[i - 1] <= '9') i--;
  size_t digits = out.signedLen - i;
  if (digits == 0 || digits > 12 || i < 5 ||
      strncmp(text + i - 5, "&ctr=", 5) != 0) {
    return;
  }
  uint64_t ctr = 0;
  for (size_t j = i; j < out.signedLen; j++) ctr = ctr * 10 + (text[j] - '0');
  out.hasCtr = true;
  out.ctr = ctr;
  out.bodyLen = i - 5;
}


size_t sceneMachineSign(const uint8_t key[SM_KEY_SIZE], char *text,
                        size_t len, size_t size, bool withCtr,
                        uint64_t ctr) {
  if (len + SM_SIGNED_EXTRA + 1 > size) return 0;
  if (withCtr) {
    char digits[21];
    int d = 0;
    do {
      digits[d++] = '0' + ctr % 10;
      ctr /= 10;
    } while (ctr > 0);
    memcpy(text + len, "&ctr=", 5);
    len += 5;
    while (d > 0) text[len++] = digits[--d];
  }
  char tag[SM_SIG_CHARS + 1];
  tagOf(key, text, len, tag);
  memcpy(text + len, "&sig=", 5);
  memcpy(text + len + 5, tag, SM_SIG_CHARS);
  len += 5 + SM_SIG_CHARS;
  text[len] = 0;
  return len;
}


bool sceneMachineVerify(const uint8_t key[SM_KEY_SIZE], const char *text,
                        const SceneMachineSigned &parts) {
  if (!parts.hasSig) return false;
  char tag[SM_SIG_CHARS + 1];
  tagOf(key, text, parts.signedLen, tag);
  // Compared in full, not stopping at the first difference.
  uint8_t diff = 0;
  const char *theirs = text + parts.signedLen + 5;
  for (size_t i = 0; i < SM_SIG_CHARS; i++) diff |= tag[i] ^ theirs[i];
  return diff == 0;
}


#if defined(ESP32)

// The random numbers mbedTLS asks for: the chip's own generator.
static int randomBytes(void *, unsigned char *out, size_t len) {
  esp_fill_random(out, len);
  return 0;
}


SceneMachineKeyExchange::SceneMachineKeyExchange() {
  mbedtls_ecdh_init(&ecdh_);
}


SceneMachineKeyExchange::~SceneMachineKeyExchange() {
  mbedtls_ecdh_free(&ecdh_);
}


bool SceneMachineKeyExchange::start(char *publicKey) {
  mbedtls_ecdh_free(&ecdh_);
  mbedtls_ecdh_init(&ecdh_);
  started_ = false;
  // mbedTLS writes the public key with its length first: 32, then 32 bytes.
  uint8_t point[33];
  size_t len = 0;
  if (mbedtls_ecdh_setup(&ecdh_, MBEDTLS_ECP_DP_CURVE25519) != 0 ||
      mbedtls_ecdh_make_public(&ecdh_, &len, point, sizeof(point),
                               randomBytes, nullptr) != 0 ||
      len != 33) {
    return false;
  }
  sceneMachineBase64(point + 1, 32, publicKey);
  started_ = true;
  return true;
}


bool SceneMachineKeyExchange::lockKey(const char *theirPublicKey, size_t len,
                                      uint8_t out[SM_KEY_SIZE]) {
  uint8_t point[33];
  point[0] = 32;
  if (!started_ || !sceneMachineUnbase64(theirPublicKey, len, point + 1, 32) ||
      mbedtls_ecdh_read_public(&ecdh_, point, sizeof(point)) != 0) {
    return false;
  }
  uint8_t secret[32];
  size_t secretLen = 0;
  if (mbedtls_ecdh_calc_secret(&ecdh_, &secretLen, secret, sizeof(secret),
                               randomBytes, nullptr) != 0) {
    return false;
  }
  sha256(secret, secretLen, "sm-pair", out);
  return true;
}

#elif defined(ESP8266)

// On the ESP8266, BearSSL's X25519: a private key is 32 random bytes,
// which it clamps itself, and keys and the secret are little-endian, as
// RFC 7748 writes them and mbedTLS reads them.

SceneMachineKeyExchange::SceneMachineKeyExchange() {}


SceneMachineKeyExchange::~SceneMachineKeyExchange() {
  memset(private_, 0, sizeof(private_));
}


bool SceneMachineKeyExchange::start(char *publicKey) {
  started_ = false;
  sceneMachineRandomBytes(private_, sizeof(private_));
  uint8_t point[32];
  const br_ec_impl *x25519 = &br_ec_c25519_m15;
  if (x25519->mulgen(point, private_, sizeof(private_), BR_EC_curve25519) !=
      32) {
    return false;
  }
  sceneMachineBase64(point, 32, publicKey);
  started_ = true;
  return true;
}


bool SceneMachineKeyExchange::lockKey(const char *theirPublicKey, size_t len,
                                      uint8_t out[SM_KEY_SIZE]) {
  uint8_t point[32];
  if (!started_ || !sceneMachineUnbase64(theirPublicKey, len, point, 32)) {
    return false;
  }
  const br_ec_impl *x25519 = &br_ec_c25519_m15;
  if (!x25519->mul(point, sizeof(point), private_, sizeof(private_),
                   BR_EC_curve25519)) {
    return false;
  }
  sha256(point, sizeof(point), "sm-pair", out);
  return true;
}

#else

// On a computer there's no key exchange (the boards' libraries do it; the
// tests check the rest), so it never starts.
SceneMachineKeyExchange::SceneMachineKeyExchange() {}


SceneMachineKeyExchange::~SceneMachineKeyExchange() {}


bool SceneMachineKeyExchange::start(char *publicKey) {
  publicKey[0] = 0;
  memset(private_, 0, sizeof(private_));
  started_ = false;
  return false;
}


bool SceneMachineKeyExchange::lockKey(const char *, size_t,
                                      uint8_t out[SM_KEY_SIZE]) {
  if (!started_) return false;
  sha256(private_, sizeof(private_), "sm-pair", out);
  return true;
}

#endif
