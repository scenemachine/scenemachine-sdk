/**
 * SceneMachineDevice.cpp: what every device does, every loop
 * (arduino/README.md, "What a device does").
 */

#include "SceneMachineDevice.h"

#include "SceneMachineHub.h"
#include "SceneMachineUsb.h"

// How long a packet can take before the radio is asked to send the next
// anyway. It's usually a millisecond or two; a hub that doesn't answer
// makes the radio retry for longer.
#define SM_SEND_WAIT_MS 50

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


// Copies a name, type or tag list in, if it's made of valid words.
static bool storeWords(char *out, size_t size, const char *text) {
  size_t len = strlen(text);
  if (len >= size) return false;
  size_t start = 0;
  for (size_t i = 0; i <= len; i++) {
    if (i == len || text[i] == ',') {
      if (!sceneMachineIsWord(text + start, i - start)) return false;
      start = i + 1;
    }
  }
  memcpy(out, text, len + 1);
  return true;
}


bool SceneMachineDevice::setName(const char *name) {
  return storeWords(name_, sizeof(name_), name) && !strchr(name, ',');
}


bool SceneMachineDevice::setType(const char *type) {
  return storeWords(type_, sizeof(type_), type) && !strchr(type, ',');
}


bool SceneMachineDevice::setTags(const char *tags) {
  return storeWords(tags_, sizeof(tags_), tags);
}


bool SceneMachineDevice::begin() {
  Serial.begin(115200);
  radioOk_ = radio_.begin(SM_HUB_CHANNEL);
  nextEs_ = esp_random() % 1000000000;   // a fresh start each boot

  uint8_t mac[6];
  char macText[18];
  radio_.mac(mac);
  SceneMachineRadio::formatMac(mac, macText);
  Serial.printf("# Scene Machine device \"%s\", MAC %s\n", name_, macText);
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
 * Everything that happens every loop: messages in, then resends and reports
 * out.
 */
void SceneMachineDevice::work() {
  sceneMachineNudgeUsb();
  readRadio();
  readSerial();
  resendEvents();
  sendReportsIfDue();
  sendNextPacket();
}


void SceneMachineDevice::readRadio() {
  if (!radioOk_) return;
  SceneMachinePacket packet;
  while (radio_.receive(packet)) {
    take((const char *)packet.data, packet.len, packet.from);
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
 */
void SceneMachineDevice::take(const char *text, size_t len,
                              const uint8_t *from) {
  if (!heard_.read(text, len)) return;

  // The page has an event: stop resending it.
  uint64_t got;
  if (heard_["got"].toCounter(got)) {
    for (Waiting &event : events_) {
      if (event.used && event.es == got) event.used = false;
    }
    return;
  }

  // Everything else that matters here is a state, with a seq.
  uint64_t seq;
  if (!heard_["seq"].toCounter(seq)) return;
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
    if (name_[0]) n += snprintf(ack + n, sizeof(ack) - n, "&name=%s", name_);
    sendMessage(ack, n, from, from != nullptr);
  }

  if (anySeq_ && seq <= lastSeq_) return;   // a repeat, or older news
  lastSeq_ = seq;
  anySeq_ = true;
  state_ = heard_;
  fresh_ = true;
  Serial.printf("# New state: %.*s\n", (int)len, text);
}


/**
 * Whether a message's filter picks this device: every one of toName, toType
 * and toTags that's present has to match.
 */
bool SceneMachineDevice::meantForMe(const SceneMachineMessage &message) const {
  SceneMachineValue name = message["toName"];
  if (name.exists() && !name.is(name_)) return false;
  SceneMachineValue type = message["toType"];
  if (type.exists() && !type.is(type_)) return false;

  SceneMachineValue tags = message["toTags"];
  for (uint8_t i = 0; i < tags.count(); i++) {
    SceneMachineValue wanted = tags.item(i);
    bool found = false;
    size_t start = 0, len = strlen(tags_);
    for (size_t j = 0; j <= len && len > 0; j++) {
      if (j == len || tags_[j] == ',') {
        if (j - start == wanted.length() &&
            strncmp(tags_ + start, wanted.text(), wanted.length()) == 0) {
          found = true;
        }
        start = j + 1;
      }
    }
    if (!found) return false;
  }
  return true;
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
void SceneMachineDevice::sendMessage(const char *message, size_t len,
                                     const uint8_t *to, bool viaRadio) {
  Serial.write((const uint8_t *)message, len);
  Serial.write('\n');
  if (!viaRadio || !radioOk_ || len > SM_MAX_MESSAGE) return;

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
