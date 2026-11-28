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

#include "SceneMachineHub.h"

#include <Preferences.h>
#include <esp_timer.h>

#include "SceneMachineUsb.h"

// If the radio hasn't said how a packet went after this long, give up.
#define SM_SEND_TIMEOUT_MS 100

// How many times the radio may refuse a packet before the request fails.
#define SM_MAX_REFUSALS 10

// How long after a computer plugs in to send the report.
#define SM_REPORT_DELAY_MS 500

// How long USB has to be gone to count as unplugged.
#define SM_UNPLUGGED_MS 200

// Where the hub keeps its room, in flash.
#define SM_HUB_FLASH "sm-hub"

// Room for the longest line the hub writes: a heard packet, every byte of
// it escaped as \u00XX, plus the rest of the JSON.
static char out[SM_MAX_PACKET * 6 + 100];


void SceneMachineHub::begin(bool externalAntenna) {
  // Room for a full queue of requests arriving at once. The usual 256
  // bytes would overflow, and the bytes that don't fit are simply lost.
  Serial.setRxBufferSize(SM_HUB_QUEUE * SM_HUB_MAX_REQUEST * 2);
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT
  // Don't stall when nobody is reading. A little patience still, so a
  // busy computer doesn't lose an answer.
  Serial.setTxTimeoutMs(20);
#endif
  memset(jobs_, 0, sizeof(jobs_));
  Preferences flash;
  flash.begin(SM_HUB_FLASH, true);
  flash.getString("room", room_, sizeof(room_));
  flash.end();
  radioOk_ = radio_.begin(SM_HUB_CHANNEL, true, externalAntenna);
  pluggedAt_ = millis();
  report("");
}


void SceneMachineHub::loop() {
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
  while (Serial.available() > 0) {
    char c = Serial.read();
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
    } else if ((end - p >= 5 && strncmp(p, "name=", 5) == 0) ||
               (end - p >= 4 && strncmp(p, "url=", 4) == 0)) {
      answerError(id, "unsupported");   // needs a USB-OTG hub (HUB.md)
    } else {
      answerError(id, "unknown command");
    }
  } else if (pipeLen == 6 && strncmp(pipe, "espnow", 6) == 0) {
    handleEspnow(id, p, end - p);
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
  if (payloadLen > SM_MAX_PACKET) {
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
  job.used = true;
  strcpy(job.id, id);
  job.len = payloadLen;
  memcpy(job.data, p, payloadLen);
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
 * Writes every packet the radio heard as an espnow event. The packet is
 * passed on as it came, only escaped so it fits inside a JSON string.
 */
void SceneMachineHub::passOnHeard() {
  SceneMachinePacket packet;
  while (radio_.receive(packet)) {
    char from[18];
    SceneMachineRadio::formatMac(packet.from, from);
    int n = snprintf(out, sizeof(out),
                     "{\"ev\":\"espnow\",\"from\":\"%s\",\"rssi\":%d,"
                     "\"message\":\"", from, packet.rssi);
    for (int i = 0; i < packet.len; i++) {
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
                   "\"firmware\":\"%s\",\"chip\":\"%s\",\"usb\":\"%s\","
                   "\"mac\":\"%s\",\"channel\":%d,\"queue\":%d,"
                   "\"room\":\"%s\",\"radio\":%s,\"dropped\":%lu,"
                   "\"uptime\":%llu}",
                   id[0] ? ",\"id\":" : "", id, SM_HUB_PROTOCOL,
                   SM_HUB_FIRMWARE, CONFIG_IDF_TARGET, SM_USB, macText,
                   radio_.channel(), SM_HUB_QUEUE, room_,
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
  Serial.write((const uint8_t *)text, len + 1);
}
