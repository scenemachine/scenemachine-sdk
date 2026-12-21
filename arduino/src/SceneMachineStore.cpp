/**
 * SceneMachineStore.cpp: the ESP8266's stand-in for Preferences (see
 * SceneMachineStore.h). On an ESP32 there's nothing here.
 */

#include "SceneMachineStore.h"

static void (*flashListeners[SM_FLASH_LISTENERS])(void *) = {};
static void *flashContexts[SM_FLASH_LISTENERS] = {};
static uint8_t flashListenerCount = 0;


void sceneMachineOnFlash(void (*listener)(void *), void *context) {
  if (flashListenerCount >= SM_FLASH_LISTENERS) return;
  flashListeners[flashListenerCount] = listener;
  flashContexts[flashListenerCount] = context;
  flashListenerCount++;
}


void sceneMachineBeforeFlash() {
  for (uint8_t i = 0; i < flashListenerCount; i++) {
    flashListeners[i](flashContexts[i]);
  }
}

#if defined(ESP8266)

#include <LittleFS.h>

// Whether the file system is mounted yet. It's mounted once, the first
// time anything is read or kept, and formatted if it never was.
static bool mounted = false;


static bool mount() {
  if (mounted) return true;
  mounted = LittleFS.begin() || (LittleFS.format() && LittleFS.begin());
  return mounted;
}


bool SceneMachineStore::begin(const char *name, bool readOnly) {
  strncpy(name_, name, sizeof(name_) - 1);
  name_[sizeof(name_) - 1] = 0;
  readOnly_ = readOnly;
  if (!mount()) return false;
  char dir[32];
  snprintf(dir, sizeof(dir), "/sm/%s", name_);
  if (!readOnly && !LittleFS.exists(dir)) LittleFS.mkdir(dir);
  return true;
}


void SceneMachineStore::pathOf(const char *key, char *out,
                               size_t size) const {
  snprintf(out, size, "/sm/%s/%s", name_, key);
}


size_t SceneMachineStore::getBytes(const char *key, void *out, size_t len) {
  char path[48];
  pathOf(key, path, sizeof(path));
  File file = LittleFS.open(path, "r");
  if (!file) return 0;
  size_t n = file.size() == len ? file.read((uint8_t *)out, len) : 0;
  file.close();
  return n;
}


size_t SceneMachineStore::putBytes(const char *key, const void *value,
                                   size_t len) {
  if (readOnly_) return 0;
  char path[48];
  pathOf(key, path, sizeof(path));
  File file = LittleFS.open(path, "w");
  if (!file) return 0;
  size_t n = file.write((const uint8_t *)value, len);
  file.close();
  return n;
}


size_t SceneMachineStore::getString(const char *key, char *out, size_t len) {
  if (len == 0) return 0;
  out[0] = 0;
  char path[48];
  pathOf(key, path, sizeof(path));
  File file = LittleFS.open(path, "r");
  if (!file) return 0;
  size_t n = file.read((uint8_t *)out, len - 1);
  out[n] = 0;
  file.close();
  return n;
}


size_t SceneMachineStore::putString(const char *key, const char *value) {
  return putBytes(key, value, strlen(value));
}


uint8_t SceneMachineStore::getUChar(const char *key, uint8_t fallback) {
  uint8_t value;
  return getBytes(key, &value, 1) == 1 ? value : fallback;
}


size_t SceneMachineStore::putUChar(const char *key, uint8_t value) {
  return putBytes(key, &value, 1);
}


uint64_t SceneMachineStore::getULong64(const char *key, uint64_t fallback) {
  uint64_t value;
  return getBytes(key, &value, 8) == 8 ? value : fallback;
}


size_t SceneMachineStore::putULong64(const char *key, uint64_t value) {
  return putBytes(key, &value, 8);
}


bool SceneMachineStore::remove(const char *key) {
  if (readOnly_) return false;
  char path[48];
  pathOf(key, path, sizeof(path));
  return LittleFS.remove(path);
}


bool SceneMachineStore::clear() {
  if (readOnly_) return false;
  char dir[32];
  snprintf(dir, sizeof(dir), "/sm/%s", name_);
  Dir files = LittleFS.openDir(dir);
  while (files.next()) {
    char path[64];
    snprintf(path, sizeof(path), "%s/%s", dir, files.fileName().c_str());
    LittleFS.remove(path);
  }
  return true;
}

#endif
