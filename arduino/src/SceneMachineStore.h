/**
 * SceneMachineStore.h: a few named values kept in flash, so a device's
 * pairing and settings survive a power cut.
 *
 * On an ESP32 it's the core's own Preferences, unchanged. The ESP8266 has
 * no Preferences, so there it's a small stand-in with the same calls,
 * keeping each value as a little file in its flash file system (LittleFS):
 * /sm/<namespace>/<key>. That way the device code is the same on both.
 *
 * Only the calls the device uses are here: begin and end, bytes, strings,
 * 8- and 64-bit numbers, remove and clear.
 */

#pragma once

#include <Arduino.h>

#if defined(ESP32)

#include <Preferences.h>
using SceneMachineStore = Preferences;

#elif defined(ESP8266)

class SceneMachineStore {
 public:
  bool begin(const char *name, bool readOnly = false);
  void end() {}

  size_t getBytes(const char *key, void *out, size_t len);
  size_t putBytes(const char *key, const void *value, size_t len);
  size_t getString(const char *key, char *out, size_t len);
  size_t putString(const char *key, const char *value);
  uint8_t getUChar(const char *key, uint8_t fallback = 0);
  size_t putUChar(const char *key, uint8_t value);
  uint64_t getULong64(const char *key, uint64_t fallback = 0);
  size_t putULong64(const char *key, uint64_t value);
  bool remove(const char *key);
  bool clear();

 private:
  void pathOf(const char *key, char *out, size_t size) const;

  char name_[16] = "";
  bool readOnly_ = false;
};

#endif
