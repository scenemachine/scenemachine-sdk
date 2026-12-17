/**
 * SceneMachineHub.cpp: how the hub reads requests, sends, and answers.
 *
 * See SceneMachineHub.h for the words and the why. In short, every pass of
 * loop() does four small things, and none of them waits:
 * 1. readUsb(): reads whatever has arrived from the page, and acts on each
 *    finished line (handleRequest()).
 * 2. pump(): gives the radio its next packet, if it's free and one is due.
 *    The queue holds the requests; the soonest-due packet goes first, so the
 *    repeats of different messages take turns.
 * 3. passOnHeard(): sends the page every message a device sent us.
 * 4. watchUsb(): notices a computer plugging in, and reports.
 */

#if defined(ESP32)   // the hub and LED strips are ESP32-only

#include "SceneMachineHub.h"

#include <Preferences.h>
#include <esp_random.h>
#include <esp_timer.h>

#include "SceneMachineMessage.h"
#include "SceneMachineUsb.h"

#ifdef SM_USB_OWN
#include <USB.h>
// The USB port, started by the hub itself so it can be named first
// (SceneMachineUsb.h). On every other kind of USB, Serial is the port.
static USBCDC usbPort;
#define SM_HUB_USB usbPort
#else
#define SM_HUB_USB Serial
#endif

// If the radio hasn't said how a packet went after this long, give up.
#define SM_SEND_TIMEOUT_MS 100

// How many times the radio may refuse a packet before the request fails.
#define SM_MAX_REFUSALS 10

// How long after a computer plugs in to send the report.
#define SM_REPORT_DELAY_MS 500

// How long USB has to be gone to count as unplugged.
#define SM_UNPLUGGED_MS 200

// Where the hub keeps its room, room key and counters, in flash.
#define SM_HUB_FLASH "sm-hub"

// How many numbers of its counter the hub sets aside in flash at a time.
#define SM_HUB_CTR_AHEAD 256

// Room for the longest line the hub writes: a heard packet, every byte of
// it escaped as \u00XX, plus the rest of the JSON.
static char out[SM_MAX_PACKET * 6 + 100];


void SceneMachineHub::begin(bool externalAntenna) {
  memset(jobs_, 0, sizeof(jobs_));
  // Its identity, the room key (made on the first start, kept from then
  // on), and the counter, set aside ahead (nextCtr()). The identity comes
  // first: USB can't start until the name is known.
  Preferences flash;
  flash.begin(SM_HUB_FLASH, false);
  flash.getString("room", room_, sizeof(room_));
  flash.getString("name", name_, sizeof(name_));
  flash.getString("url", url_, sizeof(url_));
  if (flash.getBytes("key", key_, SM_KEY_SIZE) != SM_KEY_SIZE) {
    esp_fill_random(key_, SM_KEY_SIZE);
    flash.putBytes("key", key_, SM_KEY_SIZE);
  }
  ctrNext_ = flash.getULong64("ctrhi", 0);
  ctrHigh_ = ctrNext_;
  flash.end();
  startUsb();
  radioOk_ = radio_.begin(SM_HUB_CHANNEL, true, externalAntenna);
  update_.setFirmware("hub", SM_HUB_FIRMWARE);
  pluggedAt_ = millis();
  report("");
}


/**
 * Starts the USB port. A hub that starts its own (SM_USB_OWN) names it
 * first: its name from flash, or ours, and its landing page if it has one.
 * On other boards the port's name is the chip's own, fixed in silicon.
 */
void SceneMachineHub::startUsb() {
  // Room for a full queue of requests arriving at once. The usual 256
  // bytes would overflow, and the bytes that don't fit are simply lost.
  SM_HUB_USB.setRxBufferSize(SM_HUB_QUEUE * SM_HUB_MAX_REQUEST * 2);
#ifdef SM_USB_OWN
  USB.productName(name_[0] ? name_ : SM_HUB_DEFAULT_NAME);
  USB.manufacturerName("Scene Machine");
  if (url_[0]) {
    USB.webUSB(true);
    USB.webUSBURL(url_);
  }
  usbPort.begin(115200);
  usbPort.setTxTimeoutMs(20);
  USB.begin();
#else
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT
  // Don't stall when nobody is reading. A little patience still, so a
  // busy computer doesn't lose an answer.
  Serial.setTxTimeoutMs(20);
#endif
#endif
}


void SceneMachineHub::loop() {
  sceneMachineProbation(radioOk_);
  update_.checkIdle();
  if (restartAt_ && (int32_t)(millis() - restartAt_) >= 0) ESP.restart();
  readUsb();
  pump();
  passOnHeard();
  watchUsb();
}


/**
 * Collects characters into a line, and handles each line at its newline.
 * A line too long to keep is still read to its end, so the next one starts
 * cleanly, and then answered with an error.
 */
void SceneMachineHub::readUsb() {
  while (SM_HUB_USB.available() > 0) {
    char c = SM_HUB_USB.read();
    if (c == '\r') continue;
    if (c == '\n') {
      request_[requestLen_] = 0;
      handleRequest(request_, requestLen_, requestTooLong_);
      requestLen_ = 0;
      requestTooLong_ = false;
    } else if (requestLen_ < SM_HUB_MAX_REQUEST) {
      request_[requestLen_++] = c;
    } else {
      requestTooLong_ = true;
    }
  }
}


/**
 * Whether text is a request id: 1 to 12 digits, with no leading zero, so it
 * can go into JSON as a number exactly as written.
 */
static bool isId(const char *text, size_t len) {
  if (len < 1 || len > 12) return false;
  if (len > 1 && text[0] == '0') return false;
  for (size_t i = 0; i < len; i++) {
    if (text[i] < '0' || text[i] > '9') return false;
  }
  return true;
}


/**
 * Takes the next space-separated word from [p, end), moving p past it and
 * the one space after it.
 */
static void nextWord(const char *&p, const char *end, const char *&word,
                     size_t &len) {
  word = p;
  while (p < end && *p != ' ') p++;
  len = p - word;
  if (p < end) p++;
}


/**
 * Acts on one request line: `<pipe> [id=N] <the rest>`.
 */
void SceneMachineHub::handleRequest(char *line, size_t len, bool tooLong) {
  if (len == 0 && !tooLong) return;   // a blank line: nothing to answer
  const char *p = line;
  const char *end = line + len;
  const char *pipe;
  size_t pipeLen;
  nextWord(p, end, pipe, pipeLen);

  char id[13] = "";
  if (end - p >= 3 && strncmp(p, "id=", 3) == 0) {
    const char *word;
    size_t wordLen;
    nextWord(p, end, word, wordLen);
    if (!isId(word + 3, wordLen - 3)) {
      answerError("", "bad id");
      return;
    }
    memcpy(id, word + 3, wordLen - 3);
    id[wordLen - 3] = 0;
  }

  if (tooLong) {
    answerError(id, "too long");
  } else if (pipeLen == 3 && strncmp(pipe, "hub", 3) == 0) {
    if (end - p == 6 && strncmp(p, "status", 6) == 0) {
      report(id);
    } else if (end - p >= 5 && strncmp(p, "room=", 5) == 0) {
      setRoom(id, p + 5, end - p - 5);
    } else if (end - p >= 5 && strncmp(p, "pair ", 5) == 0) {
      handlePair(id, p + 5, end - p - 5);
    } else if (end - p >= 4 && strncmp(p, "upd ", 4) == 0) {
      handleOwnUpdate(id, p + 4, end - p - 4);
    } else if (end - p >= 6 && strncmp(p, "chunk ", 6) == 0) {
      handleOwnChunk(id, p + 6, end - p - 6);
    } else if (end - p >= 5 && strncmp(p, "name=", 5) == 0) {
      setIdentity(id, "name", name_, sizeof(name_), p + 5, end - p - 5);
    } else if (end - p >= 4 && strncmp(p, "url=", 4) == 0) {
      setIdentity(id, "url", url_, sizeof(url_), p + 4, end - p - 4);
    } else if (end - p == 11 && strncmp(p, "restart-usb", 11) == 0) {
#ifdef SM_USB_OWN
      // The core can't restart TinyUSB with new names, so the whole hub
      // restarts, once the answer is out. Devices keep their looks.
      report(id);
      restartAt_ = millis() + 300;
      if (!restartAt_) restartAt_ = 1;
#else
      answerError(id, "unsupported");   // the name is fixed in silicon
#endif
    } else {
      answerError(id, "unknown command");
    }
  } else if (pipeLen == 6 && strncmp(pipe, "espnow", 6) == 0) {
    handleEspnow(id, p, end - p);
  } else if (pipeLen == 5 && strncmp(pipe, "chunk", 5) == 0) {
    handleChunk(id, p, end - p);
  } else {
    answerError(id, "unknown pipe");
  }
}


/**
 * An espnow request: `<* or MAC> <message>`. The message is queued just as it
 * came; the hub checks only that the radio can carry it.
 */
void SceneMachineHub::handleEspnow(const char *id, const char *rest,
                                   size_t len) {
  const char *p = rest;
  const char *end = rest + len;
  const char *address;
  size_t addressLen;
  nextWord(p, end, address, addressLen);
  size_t payloadLen = end - p;

  Job job = {};
  job.broadcast = addressLen == 1 && address[0] == '*';
  if (!job.broadcast &&
      !SceneMachineRadio::parseMac(address, addressLen, job.to)) {
    answerError(id, "bad address");
    return;
  }
  if (payloadLen == 0) {
    answerError(id, "empty message");
    return;
  }
  if (payloadLen > SM_MAX_PACKET - SM_SIGNED_EXTRA) {
    answerError(id, "too long");
    return;
  }
  for (size_t i = 0; i < payloadLen; i++) {
    uint8_t c = p[i];
    if (c < 0x20 || c == 0x7F) {
      answerError(id, "bad character");
      return;
    }
  }
  enqueue(id, job.broadcast, job.to, p, payloadLen);
}


/**
 * Signs a message and puts it in the queue, or answers with an error. A
 * state (it starts with seq) needs no counter of its own; anything else
 * gets the hub's next one (docs/SECURITY.md, "Counters").
 */
void SceneMachineHub::enqueue(const char *id, bool broadcast,
                              const uint8_t to[6], const char *message,
                              size_t len) {
  char text[SM_MAX_PACKET + 1];
  memcpy(text, message, len);
  bool isState = len >= 4 && strncmp(message, "seq=", 4) == 0;
  len = sceneMachineSign(key_, text, len, sizeof(text), !isState,
                         isState ? 0 : nextCtr());
  queueJob(id, broadcast, to, (const uint8_t *)text, len);
}


/**
 * Puts a packet in the queue as it is, or answers with an error.
 */
void SceneMachineHub::queueJob(const char *id, bool broadcast,
                               const uint8_t to[6], const uint8_t *data,
                               size_t len) {
  if (!radioOk_) {
    answerError(id, "no radio");
    return;
  }
  int free = -1;
  for (int i = 0; i < SM_HUB_QUEUE; i++) {
    if (!jobs_[i].used) {
      free = i;
      break;
    }
  }
  if (free < 0) {
    answerError(id, "queue full");
    return;
  }
  Job job = {};
  job.broadcast = broadcast;
  memcpy(job.to, to, 6);
  job.used = true;
  strcpy(job.id, id);
  job.len = len;
  memcpy(job.data, data, len);
  job.sendsLeft = job.broadcast ? SM_HUB_REPEATS : 1;
  job.dueAt = micros();
  job.order = nextOrder_++;
  jobs_[free] = job;
}


/**
 * Keeps the radio busy. While a packet is out, waits for the radio to say
 * how it went. When the radio is free, sends the job that's been due the
 * longest; arrival order breaks ties. A broadcast with repeats left comes
 * back due again 8 ms after the radio finished this copy, which is what
 * lets the repeats of several messages take turns.
 *
 * Why count from when the radio finished, not from when it was handed the
 * packet? On a busy channel the radio waits its turn before sending, for
 * a few milliseconds sometimes. Counting from the hand-over, a delayed copy
 * and the next one could go out only 4 ms apart, close enough for one
 * burst of noise to hit both. Counting from the finish keeps every copy at
 * least 8 ms from the one before, on the air.
 */
void SceneMachineHub::pump() {
  uint32_t now = micros();
  if (sendingJob_ >= 0) {
    bool ok = false;
    bool done = radio_.sendDone(ok);
    if (!done && now - sendingSince_ < SM_SEND_TIMEOUT_MS * 1000) return;
    Job &job = jobs_[sendingJob_];
    sendingJob_ = -1;
    if (!job.broadcast) {
      finishJob(job, done && ok);
    } else if (--job.sendsLeft == 0) {
      finishJob(job, true);
    } else {
      job.dueAt = now + SM_HUB_REPEAT_MS * 1000;
    }
  }

  int best = -1;
  for (int i = 0; i < SM_HUB_QUEUE; i++) {
    Job &job = jobs_[i];
    if (!job.used || (int32_t)(now - job.dueAt) < 0) continue;
    if (best < 0) {
      best = i;
      continue;
    }
    Job &other = jobs_[best];
    int32_t sooner = (int32_t)(job.dueAt - other.dueAt);
    if (sooner < 0 || (sooner == 0 && (int32_t)(job.order - other.order) < 0)) {
      best = i;
    }
  }
  if (best < 0) return;

  Job &job = jobs_[best];
  if (radio_.send(job.broadcast ? nullptr : job.to, job.data, job.len)) {
    sendingJob_ = best;
    sendingSince_ = now;
    return;
  }
  // Refused, usually because the radio's own queue is busy: try again
  // shortly, and give up after a few tries.
  job.dueAt = now + 2000;
  if (++job.refusals > SM_MAX_REFUSALS) {
    answerError(job.id, "radio refused");
    job.used = false;
  }
}


/**
 * A request is done: answer it and free its place in the queue. A
 * broadcast's answer has no "ok", because nothing acks a broadcast.
 */
void SceneMachineHub::finishJob(Job &job, bool ok) {
  int n;
  const char *idPart = job.id[0] ? ",\"id\":" : "";
  if (job.broadcast) {
    n = snprintf(out, sizeof(out), "{\"ev\":\"sent\"%s%s}", idPart, job.id);
  } else {
    n = snprintf(out, sizeof(out), "{\"ev\":\"sent\"%s%s,\"ok\":%s}",
                 idPart, job.id, ok ? "true" : "false");
  }
  writeLine(out, n);
  job.used = false;
}


/**
 * Writes every packet the radio heard as an espnow event. A signed one is
 * checked, its counter and signature taken off, and `auth` says how it
 * went: ok (signed with the room key, and newer than the last from that
 * device), old (signed, but a replay), bad (the wrong signature) or none
 * (not signed: a device in no room). The rest is passed on as it came,
 * only escaped so it fits inside a JSON string.
 */
void SceneMachineHub::passOnHeard() {
  SceneMachinePacket packet;
  while (radio_.receive(packet)) {
    const char *text = (const char *)packet.data;
    SceneMachineSigned parts;
    sceneMachineSplitSigned(text, packet.len, parts);
    const char *auth = "none";
    if (parts.hasSig) {
      if (!sceneMachineVerify(key_, text, parts)) {
        auth = "bad";
      } else {
        bool isEvent = parts.bodyLen >= 4 && strncmp(text, "evt=", 4) == 0;
        auth = freshFrom(packet.from, parts, isEvent) ? "ok" : "old";
      }
    }
    char from[18];
    SceneMachineRadio::formatMac(packet.from, from);
    int n = snprintf(out, sizeof(out),
                     "{\"ev\":\"espnow\",\"from\":\"%s\",\"rssi\":%d,"
                     "\"auth\":\"%s\",\"message\":\"", from, packet.rssi,
                     auth);
    for (size_t i = 0; i < parts.bodyLen; i++) {
      uint8_t c = packet.data[i];
      if (c == '"' || c == '\\') {
        out[n++] = '\\';
        out[n++] = c;
      } else if (c < 0x20 || c == 0x7F) {
        n += snprintf(out + n, 7, "\\u%04x", c);
      } else {
        out[n++] = c;
      }
    }
    out[n++] = '"';
    out[n++] = '}';
    writeLine(out, n);
  }
}


/**
 * Whether a signed message's counter is newer than the last one from that
 * device, and if so, takes note of it. For events, the last one is kept
 * in flash as well, so a recording of last week's `evt=solved` is still
 * old after the hub restarts.
 */
bool SceneMachineHub::freshFrom(const uint8_t mac[6],
                                const SceneMachineSigned &parts,
                                bool keep) {
  if (!parts.hasCtr) return false;
  Heard *slot = nullptr;
  Heard *oldest = &heard_[0];
  for (Heard &h : heard_) {
    if (h.used && memcmp(h.mac, mac, 6) == 0) {
      slot = &h;
      break;
    }
    if (!h.used || (oldest->used && h.at < oldest->at)) oldest = &h;
  }
  if (slot && parts.ctr <= slot->ctr) return false;
  if (keep) {
    char name[14];
    flashName(mac, name);
    Preferences flash;
    flash.begin(SM_HUB_FLASH, false);
    bool fresh = parts.ctr > flash.getULong64(name, 0);
    if (fresh) flash.putULong64(name, parts.ctr);
    flash.end();
    if (!fresh) return false;
  }
  if (!slot) {
    slot = oldest;
    slot->used = true;
    memcpy(slot->mac, mac, 6);
  }
  slot->ctr = parts.ctr;
  slot->at = millis();
  return true;
}


// The flash key for a device's last event counter: e and its MAC's hex.
void SceneMachineHub::flashName(const uint8_t mac[6], char out[14]) {
  snprintf(out, 14, "e%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2],
           mac[3], mac[4], mac[5]);
}


/**
 * The next number for a message the hub signs, set aside in flash
 * SM_HUB_CTR_AHEAD at a time, so a restart carries on above any number
 * already sent.
 */
uint64_t SceneMachineHub::nextCtr() {
  if (ctrNext_ >= ctrHigh_) {
    ctrHigh_ = ctrNext_ + SM_HUB_CTR_AHEAD;
    Preferences flash;
    flash.begin(SM_HUB_FLASH, false);
    flash.putULong64("ctrhi", ctrHigh_);
    flash.end();
  }
  return ctrNext_++;
}


/**
 * `hub pair <MAC> <device's public key> [<room>]`: pairs a device in no
 * room. The hub makes a key pair of its own for this one pairing, works
 * out the secret it shares with the device, and sends the device
 * `pair=1&key=...&pk=...&room=...`: the room key locked with that secret,
 * and its own public key, so the device can unlock it. Nobody listening
 * can. Answered like a message to one device. Takes about a quarter of a
 * second.
 */
void SceneMachineHub::handlePair(const char *id, const char *rest,
                                 size_t len) {
  const char *p = rest;
  const char *end = rest + len;
  const char *word;
  size_t wordLen;
  nextWord(p, end, word, wordLen);
  uint8_t to[6];
  if (!SceneMachineRadio::parseMac(word, wordLen, to)) {
    answerError(id, "bad address");
    return;
  }
  const char *theirs;
  size_t theirsLen;
  nextWord(p, end, theirs, theirsLen);
  const char *room = room_;
  size_t roomLen = strlen(room_);
  if (p < end) {
    room = p;
    roomLen = end - p;
  }

  SceneMachineKeyExchange exchange;
  char ours[SM_PUBLIC_KEY_CHARS + 1];
  uint8_t lock[SM_KEY_SIZE];
  if (!exchange.start(ours) || !exchange.lockKey(theirs, theirsLen, lock)) {
    answerError(id, "bad key");
    return;
  }
  uint8_t locked[SM_KEY_SIZE];
  for (size_t i = 0; i < SM_KEY_SIZE; i++) locked[i] = key_[i] ^ lock[i];
  char lockedText[SM_PUBLIC_KEY_CHARS + 1];
  sceneMachineBase64(locked, SM_KEY_SIZE, lockedText);

  char message[SM_MAX_PACKET + 1];
  int n = snprintf(message, sizeof(message), "pair=1&key=%s&pk=%s",
                   lockedText, ours);
  if (roomLen > 0) {
    n += snprintf(message + n, sizeof(message) - n, "&room=%.*s",
                  (int)roomLen, room);
  }

  // A device paired anew starts its own counter wherever it is: forget
  // the last one heard from it.
  for (Heard &h : heard_) {
    if (h.used && memcmp(h.mac, to, 6) == 0) h.used = false;
  }
  char name[14];
  flashName(to, name);
  Preferences flash;
  flash.begin(SM_HUB_FLASH, false);
  flash.remove(name);
  flash.end();

  enqueue(id, false, to, message, n);
}


/**
 * `chunk <MAC> <where> <base64>`: one piece of an update for a device, sent
 * to it as it is, unsigned (the image is checked as a whole by its own
 * signature, SceneMachineUpdate.h), and answered like a message to one
 * device. The packet is SM_UPDATE_PACKET, where the piece goes (4 bytes,
 * least significant first), then the piece.
 */
void SceneMachineHub::handleChunk(const char *id, const char *rest,
                                  size_t len) {
  const char *p = rest;
  const char *end = rest + len;
  const char *word;
  size_t wordLen;
  nextWord(p, end, word, wordLen);
  uint8_t to[6];
  if (!SceneMachineRadio::parseMac(word, wordLen, to)) {
    answerError(id, "bad address");
    return;
  }
  nextWord(p, end, word, wordLen);
  char *after;
  uint32_t offset = strtoul(word, &after, 10);
  size_t textLen = end - p;
  size_t bytes = textLen * 3 / 4;
  uint8_t packet[SM_MAX_PACKET];
  if (after != word + wordLen || bytes == 0 || bytes > SM_UPDATE_CHUNK ||
      !sceneMachineUnbase64(p, textLen, packet + 5, bytes)) {
    answerError(id, "bad chunk");
    return;
  }
  packet[0] = SM_UPDATE_PACKET;
  for (int i = 0; i < 4; i++) packet[1 + i] = offset >> (8 * i);
  queueJob(id, false, to, packet, bytes + 5);
}


/**
 * `hub upd <message>`: an update of the hub itself, with the messages a
 * device takes over the radio (`upd=hub&v=...`, then `upd=sig&sig=...`).
 * Answered with what a device would say, as {"ev":"upd","answer":"..."}.
 */
void SceneMachineHub::handleOwnUpdate(const char *id, const char *rest,
                                      size_t len) {
  SceneMachineMessage m;
  if (!m.read(rest, len) || !m["upd"].exists()) {
    answerError(id, "bad update");
    return;
  }
  const char *why;
  if (m["upd"].is("sig")) {
    why = update_.sign(m["sig"].text(), m["sig"].length());
  } else {
    uint64_t size;
    SceneMachineValue v = m["v"], board = m["board"], sha = m["sha"];
    if (!m["size"].toCounter(size) || size > 0xFFFFFFFFULL || !v.exists() ||
        !board.exists() || !sha.exists()) {
      answerError(id, "bad update");
      return;
    }
    why = update_.start(m["upd"].text(), m["upd"].length(), board.text(),
                        board.length(), v.text(), v.length(), (uint32_t)size,
                        sha.text(), sha.length(), m["down"].is("1"));
    if (!why && !update_.active()) {
      answerUpdate(id, "upd=wait");   // the signature is next
      return;
    }
  }
  char answer[64];
  if (why) {
    snprintf(answer, sizeof(answer), "upd=no&why=%s", why);
  } else {
    snprintf(answer, sizeof(answer), "upd=ok&have=%lu",
             (unsigned long)update_.have());
  }
  answerUpdate(id, answer);
}


/**
 * `hub chunk <where> <base64>`: one piece of the hub's own update.
 * Answered with how much has come, `upd=have&have=N`; the last with
 * `upd=done`, and the hub restarts on the new firmware a moment later.
 */
void SceneMachineHub::handleOwnChunk(const char *id, const char *rest,
                                     size_t len) {
  const char *p = rest;
  const char *end = rest + len;
  const char *word;
  size_t wordLen;
  nextWord(p, end, word, wordLen);
  char *after;
  uint32_t offset = strtoul(word, &after, 10);
  size_t textLen = end - p;
  size_t bytes = textLen * 3 / 4;
  uint8_t data[SM_UPDATE_CHUNK];
  if (after != word + wordLen || bytes == 0 || bytes > SM_UPDATE_CHUNK ||
      !sceneMachineUnbase64(p, textLen, data, bytes)) {
    answerError(id, "bad chunk");
    return;
  }
  char answer[64];
  int took = update_.take(offset, data, bytes);
  if (took < 0) {
    snprintf(answer, sizeof(answer), "upd=no&why=%s", update_.why());
  } else if (update_.done()) {
    const char *why = update_.finish();
    if (why) {
      snprintf(answer, sizeof(answer), "upd=no&why=%s", why);
    } else {
      snprintf(answer, sizeof(answer), "upd=done");
      restartAt_ = millis() + 500;
      if (!restartAt_) restartAt_ = 1;
    }
  } else {
    snprintf(answer, sizeof(answer), "upd=have&have=%lu",
             (unsigned long)update_.have());
  }
  answerUpdate(id, answer);
}


// Answers a request about the hub's own update.
void SceneMachineHub::answerUpdate(const char *id, const char *answer) {
  int n = snprintf(out, sizeof(out), "{\"ev\":\"upd\"%s%s,\"answer\":\"%s\"}",
                   id[0] ? ",\"id\":" : "", id, answer);
  writeLine(out, n);
}


/**
 * On chips with a built-in USB port, notices a computer plugging in and
 * sends the report a moment later. This matters for a hub on its own power
 * supply: it doesn't restart when USB is plugged in, so it never sends its
 * boot report to the new computer. It's only a courtesy, though: the SDK
 * asks for the report itself every time it connects, and a hub with a
 * separate USB-to-serial chip can't see the computer at all. "Plugged in"
 * flickers now and then, so only a gap of a moment counts as unplugged.
 *
 * It also nudges the USB port, so no answer gets stuck on its way out
 * (SceneMachineUsb.h says why).
 */
void SceneMachineHub::watchUsb() {
  sceneMachineNudgeUsb();
#ifdef SM_USB_BUILT_IN
  uint32_t now = millis();
  if (!Serial.isPlugged()) return;
  if (now - pluggedAt_ > SM_UNPLUGGED_MS) {
    reportAt_ = now + SM_REPORT_DELAY_MS;
    reportDue_ = true;
  }
  pluggedAt_ = now;
  if (reportDue_ && (int32_t)(now - reportAt_) >= 0) {
    reportDue_ = false;
    report("");
  }
#endif
}


/**
 * Sends the hub's report: what it is and how it's doing (docs/HUB.md).
 */
void SceneMachineHub::report(const char *id) {
  uint8_t mac[6];
  char macText[18];
  radio_.mac(mac);
  SceneMachineRadio::formatMac(mac, macText);
  int n = snprintf(out, sizeof(out),
                   "{\"ev\":\"hub\"%s%s,\"kind\":\"hub\",\"protocol\":%d,"
                   "\"firmware\":\"%s\",\"fwname\":\"hub\","
                   "\"flash\":%lu,\"chip\":\"%s\",\"usb\":\"%s\","
                   "\"mac\":\"%s\",\"channel\":%d,\"queue\":%d,"
                   "\"room\":\"%s\",\"name\":\"%s\",\"url\":\"%s\","
                   "\"signed\":true,\"radio\":%s,"
                   "\"dropped\":%lu,"
                   "\"uptime\":%llu}",
                   id[0] ? ",\"id\":" : "", id, SM_HUB_PROTOCOL,
                   SM_HUB_FIRMWARE,
                   (unsigned long)(ESP.getFlashChipSize() / (1024 * 1024)),
                   CONFIG_IDF_TARGET, SM_USB, macText,
                   radio_.channel(), SM_HUB_QUEUE, room_, name_, url_,
                   radioOk_ ? "true" : "false",
                   (unsigned long)radio_.dropped(),
                   (unsigned long long)(esp_timer_get_time() / 1000));
  writeLine(out, n);
}


/**
 * `hub room=<room>`: the room this hub belongs to, kept in flash, and
 * answered with the report. The room goes to devices when they're paired,
 * so it follows their rule for names; an empty one clears it.
 */
void SceneMachineHub::setRoom(const char *id, const char *room, size_t len) {
  if (len >= sizeof(room_)) {
    answerError(id, "too long");
    return;
  }
  for (size_t i = 0; i < len; i++) {
    char c = room[i];
    if (!isalnum(c) && c != '.' && c != '_' && c != '-') {
      answerError(id, "bad room");
      return;
    }
  }
  memcpy(room_, room, len);
  room_[len] = 0;
  Preferences flash;
  flash.begin(SM_HUB_FLASH, false);
  flash.putString("room", room_);
  flash.end();
  report(id);
}


/**
 * `hub name=<name>` and `hub url=<url>`: the hub's USB name and landing
 * page, kept in flash and answered with the report. They take effect at
 * the next `hub restart-usb`; an empty one goes back to none. Printable
 * ASCII only, without " or \, so the report can carry them as they are
 * and every computer shows them the same. Only a hub that starts its own
 * USB can use them (SM_USB_OWN); others answer "unsupported".
 */
void SceneMachineHub::setIdentity(const char *id, const char *key,
                                  char *into, size_t size, const char *text,
                                  size_t len) {
#ifdef SM_USB_OWN
  if (len >= size) {
    answerError(id, "too long");
    return;
  }
  for (size_t i = 0; i < len; i++) {
    char c = text[i];
    if (c < 0x20 || c > 0x7E || c == '"' || c == '\\') {
      answerError(id, strcmp(key, "name") == 0 ? "bad name" : "bad url");
      return;
    }
  }
  memcpy(into, text, len);
  into[len] = 0;
  Preferences flash;
  flash.begin(SM_HUB_FLASH, false);
  flash.putString(key, into);
  flash.end();
  report(id);
#else
  answerError(id, "unsupported");   // the name is fixed in silicon
#endif
}


/**
 * Answers a request that couldn't be carried out. It still counts as the
 * request's one answer.
 */
void SceneMachineHub::answerError(const char *id, const char *error) {
  int n = snprintf(out, sizeof(out), "{\"ev\":\"error\"%s%s,\"error\":\"%s\"}",
                   id[0] ? ",\"id\":" : "", id, error);
  writeLine(out, n);
}


// Writes one whole line, with its newline, in a single call.
void SceneMachineHub::writeLine(const char *text, size_t len) {
  out[len] = '\n';
  SM_HUB_USB.write((const uint8_t *)text, len + 1);
}

#endif
