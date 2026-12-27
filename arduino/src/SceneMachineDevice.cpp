/**
 * SceneMachineDevice.cpp: what every device does, every loop
 * (arduino/README.md, "What a device does").
 */

#include "SceneMachineDevice.h"

#include "SceneMachineStore.h"

#if defined(ESP32)
#include <esp_system.h>
#else
extern "C" {
#include <user_interface.h>   // the ESP8266's reset reasons
}
#endif

#include "SceneMachineHub.h"
#include "SceneMachineUsb.h"

// How long a packet can take before the radio is asked to send the next
// anyway. It's usually a millisecond or two; a hub that doesn't answer
// makes the radio retry for longer.
#define SM_SEND_WAIT_MS 50

/**
 * Whether this start was a switch-on (power, or the reset button), not a
 * crash, a watchdog or a restart the firmware asked for. Only switch-ons
 * count towards the five that make a device forget its room, so a bug that
 * crashes it five times can't.
 */
static bool switchedOn() {
#if defined(ESP32)
  switch (esp_reset_reason()) {
    case ESP_RST_PANIC:
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
    case ESP_RST_SW:
    case ESP_RST_DEEPSLEEP:
      return false;
    default:
      return true;
  }
#else
  uint32_t reason = ESP.getResetInfoPtr()->reason;
  return reason == REASON_DEFAULT_RST || reason == REASON_EXT_SYS_RST;
#endif
}


// The chip, as a device's `iam` names it: esp32c3, esp32s3, esp8266...
#if defined(ESP32)
#define SM_BOARD CONFIG_IDF_TARGET
#else
#define SM_BOARD "esp8266"
#endif

// Where a device keeps its pairing and settings, in flash.
#define SM_FLASH_NAMESPACE "sm-device"

// How many numbers of its own counter a device sets aside in flash at a
// time, so it needn't write for every message.
#define SM_CTR_AHEAD 256

// Switched on this many times, each for less than SM_RESET_WINDOW_MS: a
// device forgets its room. 10 seconds, as KAUF's own firmware gives, so
// there's time to switch off and wait until the bulb has really gone out.
#define SM_RESET_BOOTS 5

// Keys a sketch can't report: the format's own bookkeeping.
static const char *const RESERVED[] = {
  "seq", "toName", "toType", "toTags", "ack", "evt", "es", "rep", "got",
};


// Writes a whole number as digits, plus an ending zero; returns the length.
static int writeCounter(uint64_t n, char *out) {
  char digits[21];
  int d = 0;
  do {
    digits[d++] = '0' + n % 10;
    n /= 10;
  } while (n > 0);
  int o = 0;
  while (d > 0) out[o++] = digits[--d];
  out[o] = 0;
  return o;
}


// Whether a key can be reported: a valid key, and not a reserved one.
static bool isReportKey(const char *key) {
  size_t len = strlen(key);
  if (len == 0 || len > SM_MAX_KEY || !isalpha(key[0])) return false;
  for (size_t i = 1; i < len; i++) {
    if (!isalnum(key[i])) return false;
  }
  for (const char *reserved : RESERVED) {
    if (strcmp(key, reserved) == 0) return false;
  }
  return true;
}


// Whether text is a list of valid words (or one word), with no empty item.
static bool isWords(const char *text, size_t len) {
  size_t start = 0;
  for (size_t i = 0; i <= len; i++) {
    if (i == len || text[i] == ',') {
      if (!sceneMachineIsWord(text + start, i - start)) return false;
      start = i + 1;
    }
  }
  return true;
}


// Whether text could be a message's value: one item or a list of them,
// each a number, word, color or percentage. Checked by the parser itself.
static bool isValue(const char *text, size_t len) {
  if (len == 0 || len > SM_MAX_SETTING_VALUE) return false;
  char message[SM_MAX_SETTING_VALUE + 3] = "v=";
  memcpy(message + 2, text, len);
  SceneMachineMessage check;
  return check.read(message, len + 2);
}


// Copies text of a given length in, with an ending zero.
static void copyText(char *out, const char *text, size_t len) {
  memcpy(out, text, len);
  out[len] = 0;
}


// Keys a setting can't have: the setting messages' own.
static const char *const SETTING_RESERVED[] = {
    "cfg", "keep", "of", "reset", "clear", "ctr", "sig",
};


bool SceneMachineDevice::setName(const char *name) {
  size_t len = strlen(name);
  if (len > SM_MAX_NAME || !sceneMachineIsWord(name, len)) return false;
  Setting &setting = settings_[0];
  bool unchanged = strcmp(setting.value, setting.fallback) == 0;
  copyText(setting.fallback, name, len);
  if (unchanged) copyText(setting.value, name, len);
  settingsVersion_++;
  return true;
}


bool SceneMachineDevice::setType(const char *type) {
  size_t len = strlen(type);
  if (len > SM_MAX_NAME || !sceneMachineIsWord(type, len)) return false;
  copyText(type_, type, len);
  return true;
}


bool SceneMachineDevice::setFirmware(const char *version) {
  size_t len = strlen(version);
  if (len > SM_MAX_NAME || !sceneMachineIsWord(version, len)) return false;
  copyText(firmware_, version, len);
  return true;
}


bool SceneMachineDevice::setFirmware(const char *name, const char *version) {
  size_t len = strlen(name);
  if (len > SM_MAX_FIRMWARE_NAME || !sceneMachineIsWord(name, len) ||
      !setFirmware(version)) {
    return false;
  }
  update_.setFirmware(name, version);
  return true;
}


bool SceneMachineDevice::setTags(const char *tags) {
  size_t len = strlen(tags);
  if (len > SM_MAX_TAGS || (len > 0 && !isWords(tags, len))) return false;
  Setting &setting = settings_[1];
  bool unchanged = strcmp(setting.value, setting.fallback) == 0;
  copyText(setting.fallback, tags, len);
  if (unchanged) copyText(setting.value, tags, len);
  settingsVersion_++;
  return true;
}


bool SceneMachineDevice::addSetting(const char *key, const char *value) {
  size_t len = strlen(value);
  if (!isReportKey(key) || findSetting(key) || !isValue(value, len) ||
      settingCount_ == SM_MAX_SETTINGS) {
    return false;
  }
  for (const char *reserved : SETTING_RESERVED) {
    if (strcmp(key, reserved) == 0) return false;
  }
  Setting &setting = settings_[settingCount_++];
  strcpy(setting.key, key);
  copyText(setting.fallback, value, len);
  copyText(setting.value, value, len);
  if (began_) useKept(setting);
  settingsVersion_++;
  return true;
}


bool SceneMachineDevice::addSetting(const char *key, long value) {
  char text[24];
  snprintf(text, sizeof(text), "%ld", value);
  return addSetting(key, text);
}


SceneMachineValue SceneMachineDevice::setting(const char *key) const {
  const Setting *setting = findSetting(key);
  if (!setting || !setting->value[0]) return SceneMachineValue();
  return SceneMachineValue(setting->value, strlen(setting->value));
}


bool SceneMachineDevice::blinking() const {
  return (int32_t)(blinkUntil_ - millis()) > 0;
}


SceneMachineDevice::Setting *SceneMachineDevice::findSetting(const char *key) {
  for (uint8_t i = 0; i < settingCount_; i++) {
    if (strcmp(settings_[i].key, key) == 0) return &settings_[i];
  }
  return nullptr;
}


const SceneMachineDevice::Setting *SceneMachineDevice::findSetting(
    const char *key) const {
  return const_cast<SceneMachineDevice *>(this)->findSetting(key);
}


/**
 * Changes one setting, if the value suits it: a name is one word, tags are
 * words, and anything else is a value a message could carry.
 *
 * @returns false if it doesn't suit, and nothing changed
 */
bool SceneMachineDevice::changeSetting(Setting &setting, const char *value,
                                       size_t len) {
  bool ok;
  if (&setting == &settings_[0]) {
    ok = len <= SM_MAX_NAME && sceneMachineIsWord(value, len);
  } else if (&setting == &settings_[1]) {
    ok = len == 0 || (len <= SM_MAX_TAGS && isWords(value, len));
  } else {
    ok = isValue(value, len);
  }
  if (!ok) return false;
  if (strlen(setting.value) != len || strncmp(setting.value, value, len)) {
    copyText(setting.value, value, len);
    settingsVersion_++;
  }
  return true;
}


/**
 * Takes a setting's kept value from flash, if it has one. Kept settings are
 * one string, `key=value&key=value`, only those that differ from the
 * sketch's defaults, so a sketch's new default reaches the rest.
 */
void SceneMachineDevice::useKept(Setting &setting) {
  size_t keyLen = strlen(setting.key);
  const char *p = kept_;
  while (*p) {
    const char *end = strchr(p, '&');
    if (!end) end = p + strlen(p);
    const char *equals = (const char *)memchr(p, '=', end - p);
    if (equals && (size_t)(equals - p) == keyLen &&
        strncmp(p, setting.key, keyLen) == 0) {
      changeSetting(setting, equals + 1, end - equals - 1);
      return;
    }
    p = *end ? end + 1 : end;
  }
}


/**
 * Writes the settings that differ from the sketch's defaults to flash, so
 * they're back after a power cut.
 */
void SceneMachineDevice::keepSettings() {
  size_t n = 0;
  for (uint8_t i = 0; i < settingCount_; i++) {
    const Setting &s = settings_[i];
    if (strcmp(s.value, s.fallback) == 0) continue;
    n += snprintf(kept_ + n, sizeof(kept_) - n, "%s%s=%s", n ? "&" : "",
                  s.key, s.value);
  }
  SceneMachineStore flash;
  sceneMachineBeforeFlash();
  flash.begin(SM_FLASH_NAMESPACE, false);
  flash.putString("cfg", kept_);
  flash.end();
}


/**
 * Unpairs, and puts every setting back to the sketch's default, in flash
 * too. Its own counter stays, so it never counts from lower again, and
 * it makes a new key pair, ready to be paired.
 */
void SceneMachineDevice::forget() {
  paired_ = false;
  room_[0] = 0;
  kept_[0] = 0;
  anySeq_ = false;
  lastHubCtr_ = 0;
  memset(key_, 0, sizeof(key_));
  for (uint8_t i = 0; i < settingCount_; i++) {
    Setting &s = settings_[i];
    changeSetting(s, s.fallback, strlen(s.fallback));
  }
  SceneMachineStore flash;
  sceneMachineBeforeFlash();
  flash.begin(SM_FLASH_NAMESPACE, false);
  for (const char *key : {"hub", "room", "cfg", "key", "hctr"}) {
    flash.remove(key);
  }
  flash.end();
  pkReady_ = keyExchange_.start(pk_);
}


/**
 * The next number for a message this device signs. It's kept in flash
 * ahead of time, SM_CTR_AHEAD at a go, so a restart carries on above any
 * number already sent, without a write for every message.
 */
uint64_t SceneMachineDevice::nextCtr() {
  if (ctrNext_ >= ctrHigh_) {
    ctrHigh_ = ctrNext_ + SM_CTR_AHEAD;
    SceneMachineStore flash;
    sceneMachineBeforeFlash();
    flash.begin(SM_FLASH_NAMESPACE, false);
    flash.putULong64("ctrhi", ctrHigh_);
    flash.end();
  }
  return ctrNext_++;
}


/**
 * Whether a message from the hub is newer than the last one taken, by its
 * counter, and if so, takes note of it: in flash too with keep, for
 * messages a recording could do harm with after a restart.
 */
bool SceneMachineDevice::freshFromHub(const SceneMachineSigned &parts,
                                      bool keep) {
  if (!parts.hasCtr || parts.ctr <= lastHubCtr_) return false;
  lastHubCtr_ = parts.ctr;
  if (keep) {
    SceneMachineStore flash;
    sceneMachineBeforeFlash();
    flash.begin(SM_FLASH_NAMESPACE, false);
    flash.putULong64("hctr", lastHubCtr_);
    flash.end();
  }
  return true;
}


bool SceneMachineDevice::begin() {
  Serial.begin(115200);
  radioOk_ = radio_.begin(SM_HUB_CHANNEL, false, externalAntenna_);
  nextEs_ = sceneMachineRandom() % 1000000000;   // a fresh start each boot

  uint8_t mac[6];
  char macText[18];
  radio_.mac(mac);
  SceneMachineRadio::formatMac(mac, macText);
  sceneMachineNickname(mac, nickname_);
  if (!settings_[0].fallback[0]) {
    strcpy(settings_[0].fallback, nickname_);
    strcpy(settings_[0].value, nickname_);
  }

  // What the page kept here: pairing, and settings. A pairing with no
  // room key is from before signed messages, and doesn't count.
  SceneMachineStore flash;
  sceneMachineBeforeFlash();
  flash.begin(SM_FLASH_NAMESPACE, false);
  bool hasHub = flash.getBytes("hub", pairedHub_, 6) == 6;
  paired_ = hasHub && flash.getBytes("key", key_, SM_KEY_SIZE) == SM_KEY_SIZE;
  lastHubCtr_ = flash.getULong64("hctr", 0);
  flash.getString("room", room_, sizeof(room_));
  flash.getString("cfg", kept_, sizeof(kept_));
  ctrNext_ = flash.getULong64("ctrhi", 0);
  ctrHigh_ = ctrNext_;

  // Switched on and off quickly 5 times: forget the room (a hub that's
  // gone can't unpair it). The count is cleared once it has run a while.
  uint8_t boots = flash.getUChar("boots", 0);
  if (switchedOn()) {
    boots++;
    flash.putUChar("boots", boots);
    switchOns_ = boots;
  }
  flash.end();
  for (uint8_t i = 0; i < settingCount_; i++) useKept(settings_[i]);
  if (boots >= SM_RESET_BOOTS) {
    Serial.println("# Switched on and off 5 times: forgetting the room");
    justReset_ = true;
    forget();
    sceneMachineBeforeFlash();
    flash.begin(SM_FLASH_NAMESPACE, false);
    flash.putUChar("boots", 0);
    flash.end();
  } else if (hasHub && !paired_) {
    forget();
  } else if (!paired_) {
    pkReady_ = keyExchange_.start(pk_);
  }
  if (paired_) {
    memcpy(hub_, pairedHub_, 6);
    hubKnown_ = true;
  }
  began_ = true;
  settingsVersion_++;

  Serial.printf("# Scene Machine device \"%s\" (%s), MAC %s, %s\n", name(),
                nickname_, macText,
                paired_ ? "paired" : "not paired yet");
  if (!radioOk_) Serial.println("# The radio didn't start: Serial only");
  return radioOk_;
}


bool SceneMachineDevice::newState() {
  work();
  bool fresh = fresh_;
  fresh_ = false;
  return fresh;
}


/**
 * Everything that happens every loop: messages in, then answers, resends
 * and reports out.
 */
void SceneMachineDevice::work() {
  sceneMachineNudgeUsb();
  sceneMachineProbation(radioOk_);
  update_.checkIdle();
  if (restartAt_ && (int32_t)(millis() - restartAt_) >= 0) {
    Serial.println("# Restarting on the new firmware");
    Serial.flush();
    ESP.restart();
  }
  if (!bootsCleared_ && millis() > SM_RESET_WINDOW_MS) {
    bootsCleared_ = true;
    SceneMachineStore flash;
    sceneMachineBeforeFlash();
    flash.begin(SM_FLASH_NAMESPACE, false);
    flash.putUChar("boots", 0);
    flash.end();
  }
  readRadio();
  readSerial();
  if (whoDue_ && (int32_t)(millis() - whoAt_) >= 0) {
    whoDue_ = false;
    answerWho(whoViaRadio_ ? whoTo_ : nullptr);
  }
  resendEvents();
  sendReportsIfDue();
  sendNextPacket();
}


void SceneMachineDevice::readRadio() {
  if (!radioOk_) return;
  SceneMachinePacket packet;
  while (radio_.receive(packet)) {
    if (packet.len > 5 && packet.data[0] == SM_UPDATE_PACKET) {
      takeChunk(packet);
    } else {
      take((const char *)packet.data, packet.len, packet.from);
    }
  }
}


void SceneMachineDevice::readSerial() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (typedLen_ < sizeof(typed_)) {
        typed_[typedLen_++] = c;
      } else {
        typedTooLong_ = true;
      }
      continue;
    }
    if (!typedTooLong_) take(typed_, typedLen_, nullptr);
    typedLen_ = 0;
    typedTooLong_ = false;
  }
}


/**
 * Looks at one message, from the radio (from is the sender's MAC) or Serial
 * (from is nullptr). Anything that isn't a valid message, or isn't for this
 * device, is quietly ignored: `hub status`, other devices' messages, typos.
 *
 * Once paired, it obeys only messages signed with its room's key, from its
 * hub, and newer than the last (docs/SECURITY.md), or typed at its Serial
 * port. Any hub may still ask `who` or ask for a blink: that's how a room's
 * setup page finds devices.
 */
void SceneMachineDevice::take(const char *text, size_t len,
                              const uint8_t *from) {
  SceneMachineSigned parts;
  sceneMachineSplitSigned(text, len, parts);
  if (!heard_.read(text, parts.bodyLen)) return;
  bool trusted = !from || !paired_ ||
                 (memcmp(from, pairedHub_, 6) == 0 &&
                  sceneMachineVerify(key_, text, parts));
  bool counted = from && paired_;   // must be newer than the last

  // The page has an event: stop resending it.
  uint64_t got;
  if (heard_["got"].toCounter(got)) {
    if (!trusted || (counted && !freshFromHub(parts, false))) return;
    for (Waiting &event : events_) {
      if (event.used && event.es == got) event.used = false;
    }
    return;
  }

  // Everything without a seq is a command: who, blink, pair, unpair, cfg.
  uint64_t seq;
  if (!heard_["seq"].toCounter(seq)) {
    takeCommand(text, parts, from, trusted);
    return;
  }
  if (!trusted) return;
  if (from) {
    memcpy(hub_, from, 6);
    hubKnown_ = true;
  }
  if (!meantForMe(heard_)) return;

  // Asked for a "got it": answer every copy, in case an answer was lost.
  if (heard_["ack"].is("1")) {
    char ack[SM_MAX_MESSAGE + 1];
    int n = snprintf(ack, sizeof(ack), "ack=");
    n += writeCounter(seq, ack + n);
    n += snprintf(ack + n, sizeof(ack) - n, "&name=%s", name());
    sendMessage(ack, n, from, from != nullptr);
  }

  if (anySeq_ && seq <= lastSeq_) return;   // a repeat, or older news
  lastSeq_ = seq;
  anySeq_ = true;
  state_ = heard_;
  fresh_ = true;
  Serial.printf("# New state: %.*s\n", (int)parts.bodyLen, text);
}


/**
 * The messages that set a device up, rather than show something
 * (docs/MESSAGE_FORMAT.md, "Setting devices up"):
 * - `who=<n>`: answer, after a random moment, with `iam` and the settings.
 *   A broadcast comes 5 times; each n is answered once.
 * - `blink=1` (or 0 to stop): blink for SM_BLINK_MS.
 * - `pair=1&room=<room>&pk=...&key=...`: belong to the sender's room from
 *   now on. Only while in no room. pk is the hub's public key for the key
 *   exchange, and key the room key, locked with the secret it gives.
 * - `unpair=1`: belong to no room, with every setting back to its default.
 * - `room=<room>` alone: the room was renamed; keep the new name. Only
 *   from its own hub, and only once paired.
 * - `cfg=1` with settings: change them, `keep=1` to keep them in flash,
 *   `reset=<keys>` to put some back to their defaults, `clear=tags` for no
 *   tags (a message can't carry an empty value). Answers with the
 *   settings as they are now.
 */
void SceneMachineDevice::takeCommand(const char *text,
                                     const SceneMachineSigned &parts,
                                     const uint8_t *from, bool trusted) {
  uint64_t n;
  if (heard_["who"].toCounter(n)) {
    if (anyWho_ && n == lastWho_) return;
    anyWho_ = true;
    lastWho_ = n;
    whoDue_ = true;
    whoAt_ = millis() + sceneMachineRandom() % SM_WHO_SPREAD_MS;
    whoViaRadio_ = from != nullptr;
    if (from) memcpy(whoTo_, from, 6);
    return;
  }

  SceneMachineValue blink = heard_["blink"];
  if (blink.exists()) {
    blinkUntil_ = millis() + (blink.toBool() ? SM_BLINK_MS : 0);
    return;
  }

  if (heard_["pair"].is("1")) {
    if (!paired_ && from) takePairing(text, parts, from);
    return;
  }

  if (!trusted) return;
  if (from && paired_ && !freshFromHub(parts, true)) return;

  if (heard_["upd"].exists()) {
    if (from) takeUpdate(from);   // over the radio only: USB has its own way
    return;
  }

  SceneMachineValue room = heard_["room"];
  if (room.exists() && paired_ && heard_.keys() == 1) {
    if (room.length() > SM_MAX_NAME ||
        !sceneMachineIsWord(room.text(), room.length())) {
      return;
    }
    copyText(room_, room.text(), room.length());
    SceneMachineStore flash;
    sceneMachineBeforeFlash();
    flash.begin(SM_FLASH_NAMESPACE, false);
    flash.putString("room", room_);
    flash.end();
    Serial.printf("# The room is now \"%s\"\n", room_);
    answerWho(from);
    return;
  }

  if (heard_["unpair"].is("1")) {
    // The answer says it's in no room, but is still signed with the room
    // key, so the hub can tell it's real; then the key is forgotten.
    paired_ = false;
    signingAnyway_ = true;
    answerWho(from);
    signingAnyway_ = false;
    forget();
    Serial.println("# Unpaired");
    return;
  }

  if (heard_["cfg"].exists()) {
    SceneMachineValue reset = heard_["reset"];
    for (uint8_t i = 0; i < reset.count(); i++) {
      SceneMachineValue key = reset.item(i);
      for (uint8_t j = 0; j < settingCount_; j++) {
        Setting &s = settings_[j];
        if (strlen(s.key) == key.length() &&
            strncmp(s.key, key.text(), key.length()) == 0) {
          changeSetting(s, s.fallback, strlen(s.fallback));
        }
      }
    }
    if (heard_["clear"].is("tags") && settings_[1].value[0]) {
      settings_[1].value[0] = 0;
      settingsVersion_++;
    }
    for (uint8_t i = 0; i < heard_.keys(); i++) {
      Setting *s = findSetting(heard_.key(i));
      if (!s) continue;
      SceneMachineValue value = heard_[s->key];
      changeSetting(*s, value.text(), value.length());
    }
    if (heard_["keep"].is("1")) keepSettings();
    sendSettings(from);
  }
}


/**
 * Joins the room of the hub that sent a pair message: works out the key
 * that locks the room key from the hub's public key, unlocks it, and
 * keeps it only if the pair message's own signature is right with it,
 * which proves it arrived whole.
 */
void SceneMachineDevice::takePairing(const char *text,
                                     const SceneMachineSigned &parts,
                                     const uint8_t *from) {
  SceneMachineValue room = heard_["room"];
  SceneMachineValue pk = heard_["pk"];
  SceneMachineValue locked = heard_["key"];
  if ((room.exists() && (room.length() > SM_MAX_NAME ||
                         !sceneMachineIsWord(room.text(), room.length()))) ||
      !pkReady_ || !parts.hasCtr) {
    return;
  }
  uint8_t lock[SM_KEY_SIZE];
  uint8_t key[SM_KEY_SIZE];
  if (!keyExchange_.lockKey(pk.text(), pk.length(), lock) ||
      !sceneMachineUnbase64(locked.text(), locked.length(), key,
                            SM_KEY_SIZE)) {
    return;
  }
  for (size_t i = 0; i < SM_KEY_SIZE; i++) key[i] ^= lock[i];
  if (!sceneMachineVerify(key, text, parts)) return;

  memcpy(key_, key, SM_KEY_SIZE);
  copyText(room_, room.text(), room.length());
  memcpy(pairedHub_, from, 6);
  memcpy(hub_, from, 6);
  hubKnown_ = true;
  paired_ = true;
  pkReady_ = false;
  anySeq_ = false;                // this hub's numbers start fresh
  lastHubCtr_ = parts.ctr;
  SceneMachineStore flash;
  sceneMachineBeforeFlash();
  flash.begin(SM_FLASH_NAMESPACE, false);
  flash.putBytes("hub", pairedHub_, 6);
  flash.putBytes("key", key_, SM_KEY_SIZE);
  flash.putULong64("hctr", lastHubCtr_);
  flash.putString("room", room_);
  flash.end();
  Serial.printf("# Paired, with room \"%s\"\n", room_);
  answerWho(from);
}


/**
 * Says who this is, then its settings: `iam=<nickname>&board=...`.
 * `paired` is `here` if it's paired with the hub asking, `other` if with
 * another, or `none`.
 */
void SceneMachineDevice::answerWho(const uint8_t *to) {
  const char *paired = "none";
  if (paired_) {
    paired = !to || memcmp(to, pairedHub_, 6) == 0 ? "here" : "other";
  }
  char message[SM_MAX_MESSAGE + 1];
  int n = snprintf(message, sizeof(message),
                   "iam=%s&board=%s&lib=%s&paired=%s", nickname_,
                   SM_BOARD, SM_LIBRARY_VERSION, paired);
  if (room_[0]) n += snprintf(message + n, sizeof(message) - n, "&room=%s",
                              room_);
  if (type_[0]) n += snprintf(message + n, sizeof(message) - n, "&type=%s",
                              type_);
  if (firmware_[0]) {
    n += snprintf(message + n, sizeof(message) - n, "&fw=%s", firmware_);
  }
  if (update_.firmwareName()[0]) {
    n += snprintf(message + n, sizeof(message) - n, "&fwname=%s",
                  update_.firmwareName());
  }
#if defined(ESP32)
  uint32_t flashBytes = ESP.getFlashChipSize();
#else
  uint32_t flashBytes = ESP.getFlashChipRealSize();
#endif
  n += snprintf(message + n, sizeof(message) - n, "&flash=%lu",
                (unsigned long)(flashBytes / (1024 * 1024)));
  if (!paired_ && pkReady_) {
    n += snprintf(message + n, sizeof(message) - n, "&pk=%s", pk_);
  }
  sendMessage(message, n, to, to != nullptr);
  sendSettings(to);
}


/**
 * Sends every setting as it is now, as `cfg=<part>&of=<parts>&key=value...`,
 * in as many parts as they need to fit a message each. A setting with no
 * value (no tags) is left out.
 */
void SceneMachineDevice::sendSettings(const uint8_t *to) {
  // Which part each setting goes in: as many as fit after the longest
  // header, "cfg=12&of=12".
  const size_t header = 12;
  uint8_t partOf[SM_MAX_SETTINGS];
  uint8_t parts = 1;
  size_t used = header;
  for (uint8_t i = 0; i < settingCount_; i++) {
    const Setting &s = settings_[i];
    if (!s.value[0]) continue;
    size_t len = 2 + strlen(s.key) + strlen(s.value);
    if (used + len > SM_MAX_MESSAGE) {
      parts++;
      used = header;
    }
    used += len;
    partOf[i] = parts;
  }
  for (uint8_t part = 1; part <= parts; part++) {
    char message[SM_MAX_MESSAGE + 1];
    int n = snprintf(message, sizeof(message), "cfg=%d&of=%d", part, parts);
    for (uint8_t i = 0; i < settingCount_; i++) {
      const Setting &s = settings_[i];
      if (!s.value[0] || partOf[i] != part) continue;
      n += snprintf(message + n, sizeof(message) - n, "&%s=%s", s.key,
                    s.value);
    }
    sendMessage(message, n, to, to != nullptr);
  }
}


/**
 * Whether a message's filter picks this device: every one of toName, toType
 * and toTags that's present has to match.
 */
bool SceneMachineDevice::meantForMe(const SceneMachineMessage &message) const {
  SceneMachineValue name = message["toName"];
  if (name.exists() && !name.is(this->name())) return false;
  SceneMachineValue type = message["toType"];
  if (type.exists() && !type.is(type_)) return false;

  SceneMachineValue tags = message["toTags"];
  for (uint8_t i = 0; i < tags.count(); i++) {
    SceneMachineValue wanted = tags.item(i);
    if (!hasTag(wanted.text(), wanted.length())) return false;
  }
  return true;
}


// Whether this device has a tag.
bool SceneMachineDevice::hasTag(const char *tag, size_t len) const {
  const char *tags = settings_[1].value;
  size_t start = 0, all = strlen(tags);
  for (size_t j = 0; j <= all && all > 0; j++) {
    if (j == all || tags[j] == ',') {
      if (j - start == len && strncmp(tags + start, tag, len) == 0) {
        return true;
      }
      start = j + 1;
    }
  }
  return false;
}


bool SceneMachineDevice::report(const char *key, bool value) {
  return setReport(key, value ? "1" : "0");
}


bool SceneMachineDevice::report(const char *key, long value) {
  char text[24];
  snprintf(text, sizeof(text), "%ld", value);
  return setReport(key, text);
}


bool SceneMachineDevice::report(const char *key, unsigned long value) {
  char text[24];
  snprintf(text, sizeof(text), "%lu", value);
  return setReport(key, text);
}


bool SceneMachineDevice::report(const char *key, double value) {
  char text[24];
  if (!sceneMachineFormatNumber(value, text)) return false;
  return setReport(key, text);
}


bool SceneMachineDevice::report(const char *key, const char *value) {
  if (!sceneMachineIsWord(value, strlen(value))) return false;
  return setReport(key, value);
}


/**
 * Stores one reported value, marking the reports changed if it's new.
 */
bool SceneMachineDevice::setReport(const char *key, const char *value) {
  bool ok = false;
  if (isReportKey(key) && strlen(value) <= SM_MAX_REPORT_VALUE) {
    Reported *slot = nullptr;
    size_t messageLen = 5;   // "rep=1"
    for (uint8_t i = 0; i < reportCount_; i++) {
      if (strcmp(reports_[i].key, key) == 0) {
        slot = &reports_[i];
      } else {
        messageLen += 2 + strlen(reports_[i].key) + strlen(reports_[i].value);
      }
    }
    messageLen += 2 + strlen(key) + strlen(value);
    if (!slot && reportCount_ < SM_MAX_REPORTS) {
      slot = &reports_[reportCount_++];
      strcpy(slot->key, key);
      slot->value[0] = 0;
      reportsChanged_ = true;
    }
    if (slot && messageLen <= SM_MAX_MESSAGE) {
      if (strcmp(slot->value, value) != 0) {
        strcpy(slot->value, value);
        reportsChanged_ = true;
      }
      ok = true;
    }
  }
  work();
  return ok;
}


/**
 * Sends `rep=1` with every reported value, when one changed (but not
 * sooner than SM_REPORT_GAP_MS after the last), and every
 * SM_REPORT_EVERY_MS anyway. Keys go in the format's order: sorted by
 * character code.
 */
void SceneMachineDevice::sendReportsIfDue() {
  if (reportCount_ == 0) return;
  uint32_t since = millis() - reportSentAt_;
  bool due = (reportsChanged_ && since >= SM_REPORT_GAP_MS) ||
             since >= SM_REPORT_EVERY_MS;
  if (!due) return;

  char message[SM_MAX_MESSAGE + 1];
  int n = snprintf(message, sizeof(message), "rep=1");
  const char *after = "";   // the last key written
  for (uint8_t written = 0; written < reportCount_; written++) {
    const Reported *next = nullptr;
    for (uint8_t i = 0; i < reportCount_; i++) {
      const Reported &r = reports_[i];
      if (written > 0 && strcmp(r.key, after) <= 0) continue;
      if (!next || strcmp(r.key, next->key) < 0) next = &r;
    }
    n += snprintf(message + n, sizeof(message) - n, "&%s=%s", next->key,
                  next->value);
    after = next->key;
  }
  sendMessage(message, n, hubKnown_ ? hub_ : nullptr);
  reportsChanged_ = false;
  reportSentAt_ = millis();
}


bool SceneMachineDevice::sendEvent(const char *name) {
  size_t len = strlen(name);
  if (len > SM_MAX_NAME || !sceneMachineIsWord(name, len)) return false;

  // A free slot, or else the oldest.
  Waiting *slot = &events_[0];
  for (Waiting &event : events_) {
    if (!event.used) {
      slot = &event;
      break;
    }
    if (event.firstSentAt - slot->firstSentAt > 0x80000000UL) slot = &event;
  }
  slot->used = true;
  strcpy(slot->name, name);
  slot->es = nextEs_++;
  slot->firstSentAt = millis();
  sendEventLine(*slot);
  work();
  return true;
}


/**
 * Sends each waiting event again when it's due: every SM_EVENT_FAST_MS
 * for its first SM_EVENT_FAST_FOR_MS, then every SM_EVENT_SLOW_MS.
 */
void SceneMachineDevice::resendEvents() {
  uint32_t now = millis();
  for (Waiting &event : events_) {
    if (!event.used) continue;
    uint32_t every = now - event.firstSentAt < SM_EVENT_FAST_FOR_MS
                         ? SM_EVENT_FAST_MS
                         : SM_EVENT_SLOW_MS;
    if (now - event.lastSentAt >= every) sendEventLine(event);
  }
}


void SceneMachineDevice::sendEventLine(Waiting &event) {
  char message[SM_MAX_MESSAGE + 1];
  int n = snprintf(message, sizeof(message), "evt=%s&es=", event.name);
  n += writeCounter(event.es, message + n);
  sendMessage(message, n, hubKnown_ ? hub_ : nullptr);
  event.lastSentAt = millis();
}


/**
 * Sends a message: on Serial always, and on the radio too unless it's an
 * answer to a message that came in on Serial. On the radio it goes to `to`,
 * or to everyone if to is nullptr.
 *
 * Why a queue? The radio sends one packet at a time, and waiting for each
 * to finish would stall the sketch's loop, and with it an animation. So a
 * packet waits in the queue, and work() hands it to the radio when the one
 * before has gone.
 */
void SceneMachineDevice::sendMessage(const char *text, size_t len,
                                     const uint8_t *to, bool viaRadio) {
  if (len > SM_MAX_MESSAGE) return;
  // Once paired, signed, with a counter: the hub checks both.
  char message[SM_MAX_PACKET + 1];
  memcpy(message, text, len);
  if (paired_ || signingAnyway_) {
    len = sceneMachineSign(key_, message, len, sizeof(message), true,
                           nextCtr());
  }
  Serial.write((const uint8_t *)message, len);
  Serial.write('\n');
  if (!viaRadio || !radioOk_) return;

  if (queued_ == SM_SEND_QUEUE) {          // full: drop the oldest
    queueStart_ = (queueStart_ + 1) % SM_SEND_QUEUE;
    queued_--;
  }
  Outgoing &packet = queue_[(queueStart_ + queued_) % SM_SEND_QUEUE];
  packet.toHub = to != nullptr;
  if (to) memcpy(packet.to, to, 6);
  packet.len = len;
  memcpy(packet.data, message, len);
  queued_++;
  sendNextPacket();
}


/**
 * Hands the next waiting packet to the radio, once the last one has gone
 * (or has taken longer than SM_SEND_WAIT_MS). It never waits.
 */
void SceneMachineDevice::sendNextPacket() {
  if (sending_) {
    bool ok;
    if (radio_.sendDone(ok) || millis() - sentAt_ >= SM_SEND_WAIT_MS) {
      sending_ = false;
    }
  }
  if (sending_ || queued_ == 0) return;

  Outgoing &packet = queue_[queueStart_];
  queueStart_ = (queueStart_ + 1) % SM_SEND_QUEUE;
  queued_--;
  if (radio_.send(packet.toHub ? packet.to : nullptr,
                  (const uint8_t *)packet.data, packet.len)) {
    sending_ = true;
    sentAt_ = millis();
  }
}


/**
 * An update's messages (docs/MESSAGE_FORMAT.md, "Firmware updates"):
 * - `upd=<name>&v=<version>&board=<board>&size=<bytes>&sha=<SHA-256>`,
 *   with `down=1` for an older version on purpose: what the image is.
 *   Refused at once if it isn't for this firmware and board; the same
 *   image again is answered with how much has come, so it can go on.
 * - `upd=sig&sig=<signature>`: the publisher's, over what the image is.
 *   If it's right, room is made, and chunks are taken.
 * A paired device takes them only from its hub (signed and fresh, checked
 * before this); one in no room from any hub, though only its own hub may
 * ask for an older version.
 */
void SceneMachineDevice::takeUpdate(const uint8_t *from) {
  SceneMachineValue upd = heard_["upd"];
  if (upd.is("sig")) {
    if (memcmp(from, updateFrom_, 6) != 0) return;
    SceneMachineValue sig = heard_["sig"];
    const char *why = update_.sign(sig.text(), sig.length());
    if (why) {
      answerUpdate("no", why);
    } else {
      chunksSince_ = 0;
      answerUpdate("ok");
    }
    return;
  }
  uint64_t size;
  SceneMachineValue v = heard_["v"];
  SceneMachineValue board = heard_["board"];
  SceneMachineValue sha = heard_["sha"];
  if (!heard_["size"].toCounter(size) || size > 0xFFFFFFFFULL ||
      !v.exists() || !board.exists() || !sha.exists()) {
    return;
  }
  bool downgrade = paired_ && heard_["down"].is("1");
  memcpy(updateFrom_, from, 6);
  const char *why = update_.start(upd.text(), upd.length(), board.text(),
                                  board.length(), v.text(), v.length(),
                                  (uint32_t)size, sha.text(), sha.length(),
                                  downgrade);
  if (why) {
    answerUpdate("no", why);
  } else if (update_.active()) {
    answerUpdate("ok");           // the same image: go on from here
  }
}


/**
 * One chunk of an update: SM_UPDATE_PACKET, where it goes (4 bytes, least
 * significant first), then the bytes. Only from whoever started the
 * update. Every SM_UPDATE_ANSWER_EVERY chunks, and at any chunk out of
 * order (a lost one, or one sent again), the device answers how much it
 * has, so the sender knows where to go on. The last one is checked,
 * written, and the device restarts on the new firmware a moment later.
 */
void SceneMachineDevice::takeChunk(const SceneMachinePacket &packet) {
  if (!update_.active() || memcmp(packet.from, updateFrom_, 6) != 0) return;
  const uint8_t *d = packet.data;
  uint32_t offset = d[1] | (uint32_t)d[2] << 8 | (uint32_t)d[3] << 16 |
                    (uint32_t)d[4] << 24;
  int took = update_.take(offset, d + 5, packet.len - 5);
  if (took < 0) {
    answerUpdate("no", update_.why());
    return;
  }
  if (took == 0) {
    if (millis() - updateAnsweredAt_ >= 100) answerUpdate("have");
    return;
  }
  if (update_.done()) {
    const char *why = update_.finish();
    if (why) {
      answerUpdate("no", why);
      return;
    }
    answerUpdate("done");
    Serial.println("# New firmware in: restarting in a moment");
    restartAt_ = millis() + 1000;  // time for the answer to go out
    if (!restartAt_) restartAt_ = 1;
    return;
  }
  if (++chunksSince_ >= SM_UPDATE_ANSWER_EVERY) answerUpdate("have");
}


/**
 * Answers the update's sender: `upd=ok&have=N`, `upd=have&have=N`,
 * `upd=done`, or `upd=no&why=<reason>`.
 */
void SceneMachineDevice::answerUpdate(const char *what, const char *why) {
  char message[SM_MAX_MESSAGE + 1];
  int n;
  if (why) {
    n = snprintf(message, sizeof(message), "upd=no&why=%s", why);
    Serial.printf("# Update refused: %s\n", why);
  } else if (strcmp(what, "done") == 0) {
    n = snprintf(message, sizeof(message), "upd=done");
  } else {
    n = snprintf(message, sizeof(message), "upd=%s&have=%lu", what,
                 (unsigned long)update_.have());
  }
  chunksSince_ = 0;
  updateAnsweredAt_ = millis();
  sendMessage(message, n, updateFrom_);
}
