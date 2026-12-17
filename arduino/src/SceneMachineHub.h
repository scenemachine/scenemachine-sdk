/**
 * SceneMachineHub.h: the hub, the board between a web page and the room.
 *
 * The hub sits on a computer's USB. A web page sends it requests, one text
 * line each, and the hub carries them out and answers with JSON lines
 * (docs/HUB.md, "The USB protocol"). A few words:
 * - Request: one line from the page, like
 *   `espnow id=7 * seq=1042&effect=flame`, meaning "broadcast this
 *   message". A message is what devices read (docs/MESSAGE_FORMAT.md); a
 *   line is one line of text on the USB port.
 * - id: a number the page puts on each request, so it can tell which answer
 *   belongs to which request.
 * - Answer: the one JSON line the hub sends back for each request, like
 *   {"ev":"sent","id":7}, once the request is done.
 * - Pipe: the first word of a request, naming what it's for: `hub` for the
 *   hub itself, `espnow` for the radio. More pipes come later (serial, http,
 *   udp).
 *
 * The hub stays thin: it never reads the messages it carries to devices. The
 * page decides what to send; the hub only gets it on the air reliably.
 *
 * Why does every request get exactly one answer? So the page always knows
 * how busy the hub is. The hub has room for `queue` requests at a time
 * (it says how many in its report). The page counts the requests it has
 * sent that haven't been answered yet, and waits while that count is
 * full. That way the hub's queue can never overflow, and no request is
 * ever silently lost. (An earlier design had the hub shout "queue full",
 * but by the time the page heard it, it could already have sent more.)
 *
 * Why are broadcasts sent 5 times? Radio packets get lost now and then
 * (0.2 to 1% of them, even on a quiet bench), and a broadcast has no ack
 * to say so. Sending each one 5 times, 8 ms apart, gets it through almost
 * always (docs/ARCHITECTURE.md, "What we measured"). Devices ignore the
 * repeats, because each message carries a sequence number they've already
 * seen.
 *
 * And why do the repeats of different messages take turns, A1 B1 A2 B2...,
 * instead of finishing A before starting B? So nothing waits and nothing
 * gets cut off. If A had to finish first, B would wait 40 ms. If B simply
 * replaced A, which an earlier hub did, A could lose its last repeats, and
 * a device that missed A's first copies would miss A entirely. Taking turns,
 * every message gets all 5 copies and the first one goes out right away.
 */

#pragma once

#include <Arduino.h>
#include "SceneMachineRadio.h"
#include "SceneMachineSign.h"
#include "SceneMachineUpdate.h"

// The hub firmware's version, in its report.
#define SM_HUB_FIRMWARE "0.4.1"

// The USB protocol's version, in its report. It changes only when an
// older SDK couldn't talk to this hub.
#define SM_HUB_PROTOCOL 2

// How many requests the hub holds at a time.
#define SM_HUB_QUEUE 8

// How many times each broadcast is sent, and how far apart.
#define SM_HUB_REPEATS 5
#define SM_HUB_REPEAT_MS 8

// The longest request line: a chunk of an update, in base64, with its
// address and where it goes.
#define SM_HUB_MAX_REQUEST 400

// How many devices' last counters the hub keeps in memory.
#define SM_HUB_HEARD 32

// The radio channel, until setup picks one (ROADMAP.md, milestone 12).
#define SM_HUB_CHANNEL 1

// The hub's USB name until the page gives it one, and the longest name and
// landing page it keeps (docs/HUB.md, "The hub's identity").
#define SM_HUB_DEFAULT_NAME "Scene Machine hub"
#define SM_HUB_NAME_MAX 60
#define SM_HUB_URL_MAX 200


/**
 * The hub. Make one, then call begin() from setup() and loop() from loop().
 */
class SceneMachineHub {
 public:
  /**
   * Starts USB and the radio, and sends the hub's report.
   *
   * @param externalAntenna on a XIAO ESP32-C6, use the antenna socket
   */
  void begin(bool externalAntenna = false);

  // Does whatever is due: reads requests, sends, answers, passes on
  // what devices say.
  void loop();

 private:
  // One request waiting in the queue, or being sent.
  struct Job {
    bool used;
    char id[13];                  // the request's id as written, or ""
    bool broadcast;
    uint8_t to[6];
    uint8_t len;
    uint8_t data[SM_MAX_PACKET];
    uint8_t sendsLeft;
    uint8_t refusals;             // times the radio wouldn't take it
    uint32_t dueAt;               // micros() when it may next be sent
    uint32_t order;               // arrival order, to break ties
  };

  void readUsb();
  void handleRequest(char *line, size_t len, bool tooLong);
  void handleEspnow(const char *id, const char *rest, size_t len);
  void handlePair(const char *id, const char *rest, size_t len);
  void enqueue(const char *id, bool broadcast, const uint8_t to[6],
               const char *message, size_t len);
  void queueJob(const char *id, bool broadcast, const uint8_t to[6],
                const uint8_t *data, size_t len);
  void handleChunk(const char *id, const char *rest, size_t len);
  void handleOwnUpdate(const char *id, const char *rest, size_t len);
  void handleOwnChunk(const char *id, const char *rest, size_t len);
  void answerUpdate(const char *id, const char *answer);
  bool freshFrom(const uint8_t mac[6], const SceneMachineSigned &parts,
                 bool keep);
  static void flashName(const uint8_t mac[6], char out[14]);
  uint64_t nextCtr();
  void pump();
  void finishJob(Job &job, bool ok);
  void passOnHeard();
  void watchUsb();
  void report(const char *id);
  void setRoom(const char *id, const char *room, size_t len);
  void setIdentity(const char *id, const char *key, char *into, size_t size,
                   const char *text, size_t len);
  void startUsb();
  void answerError(const char *id, const char *error);
  void writeLine(const char *text, size_t len);

  SceneMachineRadio radio_;
  bool radioOk_ = false;
  SceneMachineUpdate update_;     // the hub's own, over USB
  uint32_t restartAt_ = 0;
  char room_[33] = "";            // the room it belongs to, or ""
  char name_[SM_HUB_NAME_MAX + 1] = "";   // its USB name, or "" for ours
  char url_[SM_HUB_URL_MAX + 1] = "";     // its landing page, or ""

  // Signing (docs/SECURITY.md): the room key, the hub's own counter, and
  // the last counter heard from each device.
  struct Heard {
    bool used;
    uint8_t mac[6];
    uint64_t ctr;
    uint32_t at;                  // millis() when last heard
  };
  uint8_t key_[SM_KEY_SIZE];
  uint64_t ctrNext_ = 0;
  uint64_t ctrHigh_ = 0;
  Heard heard_[SM_HUB_HEARD] = {};
  Job jobs_[SM_HUB_QUEUE];
  uint32_t nextOrder_ = 0;
  int sendingJob_ = -1;           // which job the radio has, or -1
  uint32_t sendingSince_ = 0;    // micros() when it went to the radio

  char request_[SM_HUB_MAX_REQUEST + 1];
  size_t requestLen_ = 0;
  bool requestTooLong_ = false;

  uint32_t pluggedAt_ = 0;        // millis() when USB was last seen
  bool reportDue_ = false;
  uint32_t reportAt_ = 0;         // millis() when the report is due
};
