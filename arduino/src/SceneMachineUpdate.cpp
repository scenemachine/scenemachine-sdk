/**
 * SceneMachineUpdate.cpp: an update's checks, and the chip's own updater
 * behind them (SceneMachineUpdate.h says why each check is there).
 */

#if defined(ESP32) || defined(ESP8266)

#include "SceneMachineUpdate.h"
#include "SceneMachineStore.h"

#include "SceneMachineSign.h"

#if defined(ESP32)
#include <Update.h>
#include <esp_ota_ops.h>
#include <mbedtls/ecdsa.h>
#include <mbedtls/sha256.h>
typedef mbedtls_sha256_context HashContext;
#define SM_BOARD_NAME CONFIG_IDF_TARGET
#else
#include <StackThunk.h>
#include <Updater.h>
#include <bearssl/bearssl.h>
typedef br_sha256_context HashContext;
#define SM_BOARD_NAME "esp8266"

/**
 * BearSSL's P-256 check needs more stack than the 4 KB the ESP8266 gives
 * loop(): run there, it overflows and the chip restarts (exception 5). So
 * it runs on the second stack the ESP8266 core keeps for BearSSL, through
 * a "thunk", as the core's own TLS and signed updates do.
 */
extern "C" uint32_t sceneMachineVerifyP256(const unsigned char *hash,
                                           const br_ec_public_key *key,
                                           const unsigned char *signature) {
  return br_ecdsa_i15_vrfy_raw(&br_ec_p256_m15, hash, 32, key, signature, 64);
}
make_stack_thunk(sceneMachineVerifyP256);
extern "C" uint32_t thunk_sceneMachineVerifyP256(
    const unsigned char *hash, const br_ec_public_key *key,
    const unsigned char *signature);
#endif

// Our publisher key's public half (arduino/tools/sign_image.py --public).
// Its private half is kept off every repository, by the project's owner.
const uint8_t SM_PUBLISHER_KEY[65] = {
  0x04, 0xa8, 0x88, 0x69, 0x81, 0xbd, 0xab, 0x0c, 0x93, 0xff, 0x95, 0x89, 0xb5,
  0x0c, 0x78, 0x16, 0xa8, 0x18, 0x4a, 0x48, 0x65, 0x05, 0xc9, 0xbc, 0x28, 0x95,
  0x80, 0x33, 0x16, 0x06, 0xcc, 0x99, 0x3f, 0x90, 0x90, 0x94, 0x7f, 0x56, 0xc8,
  0x33, 0x04, 0xda, 0x94, 0xf2, 0x6e, 0xac, 0xae, 0x2c, 0xf4, 0x0f, 0x87, 0x6c,
  0x97, 0x3d, 0xc8, 0xed, 0x16, 0xba, 0x0a, 0xb8, 0x40, 0x9c, 0xd4, 0x3e, 0x82
};


// SHA-256, a piece at a time, on whichever chip.
static void hashStart(HashContext *h) {
#if defined(ESP32)
  mbedtls_sha256_init(h);
  mbedtls_sha256_starts(h, 0);
#else
  br_sha256_init(h);
#endif
}

static void hashAdd(HashContext *h, const uint8_t *data, size_t len) {
#if defined(ESP32)
  mbedtls_sha256_update(h, data, len);
#else
  br_sha256_update(h, data, len);
#endif
}

static void hashEnd(HashContext *h, uint8_t out[32]) {
#if defined(ESP32)
  mbedtls_sha256_finish(h, out);
  mbedtls_sha256_free(h);
#else
  br_sha256_out(h, out);
#endif
}


bool sceneMachineVerifySignature(const uint8_t publicKey[65],
                                 const char *text, size_t len,
                                 const uint8_t signature[64]) {
  uint8_t hash[32];
  HashContext h;
  hashStart(&h);
  hashAdd(&h, (const uint8_t *)text, len);
  hashEnd(&h, hash);
#if defined(ESP32)
  mbedtls_ecp_group group;
  mbedtls_ecp_point q;
  mbedtls_mpi r, s;
  mbedtls_ecp_group_init(&group);
  mbedtls_ecp_point_init(&q);
  mbedtls_mpi_init(&r);
  mbedtls_mpi_init(&s);
  bool ok = mbedtls_ecp_group_load(&group, MBEDTLS_ECP_DP_SECP256R1) == 0 &&
            mbedtls_ecp_point_read_binary(&group, &q, publicKey, 65) == 0 &&
            mbedtls_mpi_read_binary(&r, signature, 32) == 0 &&
            mbedtls_mpi_read_binary(&s, signature + 32, 32) == 0 &&
            mbedtls_ecdsa_verify(&group, hash, 32, &q, &r, &s) == 0;
  mbedtls_mpi_free(&s);
  mbedtls_mpi_free(&r);
  mbedtls_ecp_point_free(&q);
  mbedtls_ecp_group_free(&group);
  return ok;
#else
  br_ec_public_key key;
  key.curve = BR_EC_secp256r1;
  key.q = (unsigned char *)publicKey;
  key.qlen = 65;
  stack_thunk_add_ref();
  uint32_t ok = thunk_sceneMachineVerifyP256(hash, &key, signature);
  stack_thunk_del_ref();
  return ok == 1;
#endif
}


#if defined(ESP32)
/**
 * The ESP32 core keeps a new image without asking unless a sketch says it
 * will decide later; this says so, and sceneMachineProbation() decides.
 * It's the core's C function, so it has to be declared as C: as C++ it
 * would be a different function, never called, and every new image would
 * be kept at once, crashing or not.
 */
extern "C" bool verifyRollbackLater() { return true; }
#endif


void sceneMachineProbation(bool radioOk) {
#if defined(ESP32)
  static bool decided = false;
  if (decided || !radioOk || millis() < SM_PROBATION_MS) return;
  decided = true;
  esp_ota_img_states_t state;
  const esp_partition_t *running = esp_ota_get_running_partition();
  if (esp_ota_get_state_partition(running, &state) == ESP_OK &&
      state == ESP_OTA_IMG_PENDING_VERIFY) {
    esp_ota_mark_app_valid_cancel_rollback();
    Serial.println("# The new firmware ran its first 30 seconds: kept");
  }
#else
  (void)radioOk;
#endif
}


int sceneMachineCompareVersions(const char *a, const char *b) {
  while (*a || *b) {
    if (isdigit(*a) && isdigit(*b)) {
      unsigned long x = strtoul(a, (char **)&a, 10);
      unsigned long y = strtoul(b, (char **)&b, 10);
      if (x != y) return x < y ? -1 : 1;
    } else {
      if (*a != *b) return (unsigned char)*a < (unsigned char)*b ? -1 : 1;
      a++;
      b++;
    }
  }
  return 0;
}


void SceneMachineUpdate::setFirmware(const char *name, const char *version) {
  snprintf(name_, sizeof(name_), "%s", name);
  snprintf(version_, sizeof(version_), "%s", version);
}


const char *SceneMachineUpdate::start(const char *name, size_t nameLen,
                                      const char *board, size_t boardLen,
                                      const char *version, size_t versionLen,
                                      uint32_t size, const char *sha,
                                      size_t shaLen, bool downgrade) {
  if (!name_[0] || nameLen != strlen(name_) || strncmp(name, name_, nameLen)) {
    return "name";
  }
  if (boardLen != strlen(SM_BOARD_NAME) ||
      strncmp(board, SM_BOARD_NAME, boardLen)) {
    return "board";
  }
  char v[33];
  if (versionLen >= sizeof(v)) return "older";
  memcpy(v, version, versionLen);
  v[versionLen] = 0;
  if (!downgrade && sceneMachineCompareVersions(v, version_) < 0) {
    return "older";
  }
  uint8_t digest[32];
  if (size == 0 || !sceneMachineUnbase64(sha, shaLen, digest, 32)) {
    return "size";
  }

  // The same image again: carry on where it got to.
  bool same = (active_ || started_) && size == size_ &&
              memcmp(digest, sha_, 32) == 0;
  if (same) return nullptr;
  cancel();
  statementLen_ = snprintf(statement_, sizeof(statement_),
                           "sm-fw|%s|%s|%s|%lu|%.*s", name_, SM_BOARD_NAME,
                           v, (unsigned long)size, (int)shaLen, sha);
  memcpy(sha_, digest, 32);
  size_ = size;
  started_ = true;
  return nullptr;
}


const char *SceneMachineUpdate::sign(const char *signature, size_t len) {
  if (active_) return nullptr;            // already under way
  if (!started_) return "start";
  uint8_t raw[64];
  if (!sceneMachineUnbase64(signature, len, raw, 64) ||
      !sceneMachineVerifySignature(publisherKey_, statement_, statementLen_,
                                   raw)) {
    started_ = false;
    return "sig";
  }
  sceneMachineBeforeFlash();
  if (!Update.begin(size_)) {
    started_ = false;
#if defined(ESP32)
    Update.abort();
#endif
    return "size";
  }
  HashContext *h = new HashContext;
  hashStart(h);
  hash_ = h;
  have_ = 0;
  active_ = true;
  started_ = false;
  lastAt_ = millis();
  return nullptr;
}


int SceneMachineUpdate::take(uint32_t offset, const uint8_t *data,
                             size_t len) {
  if (!active_ || offset != have_ || len == 0 || have_ + len > size_) {
    return 0;
  }
  lastAt_ = millis();
  HashContext *h = (HashContext *)hash_;
  hashAdd(h, data, len);
  if (have_ + len == size_) {
    uint8_t digest[32];
    hashEnd(h, digest);
    delete h;
    hash_ = nullptr;
    if (memcmp(digest, sha_, 32) != 0) {
      cancel();
      why_ = "hash";
      return -1;
    }
  }
  // Each write waits for a strip's frame to finish (sceneMachineOnFlash),
  // or the strip would flicker all through an update.
  sceneMachineBeforeFlash();
  if (Update.write((uint8_t *)data, len) != len) {
    cancel();
    why_ = "flash";
    return -1;
  }
  have_ += len;
  return 1;
}


const char *SceneMachineUpdate::finish() {
  if (!done()) return "flash";
  sceneMachineBeforeFlash();
  bool ok = Update.end();
  active_ = false;
  return ok ? nullptr : "flash";
}


void SceneMachineUpdate::cancel() {
  if (active_) {
#if defined(ESP32)
    Update.abort();
#else
    Update.end(false);   // short of the whole image: dropped, not kept
#endif
  }
  if (hash_) {
    uint8_t ignored[32];
    hashEnd((HashContext *)hash_, ignored);
    delete (HashContext *)hash_;
    hash_ = nullptr;
  }
  active_ = false;
  started_ = false;
  have_ = 0;
}


void SceneMachineUpdate::checkIdle() {
  if (active_ && millis() - lastAt_ > SM_UPDATE_IDLE_MS) {
    Serial.println("# The update stopped coming: given up");
    cancel();
  }
}


float SceneMachineUpdate::progress() const {
  if (!active_ || size_ == 0) return -1;
  return (float)have_ / size_;
}

#endif
