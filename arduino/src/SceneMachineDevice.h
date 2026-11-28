/**
 * SceneMachineDevice.h: a board the room can drive and hear from.
 *
 * A device listens for messages from the hub, over the radio or its USB
 * cable, and keeps the newest state meant for it. The sketch asks for it
 * once per loop, and tells the room how things are, or what just happened.
 * A few words:
 * - State: what the page wants this device to be right now, like
 *   `lit=1`. A new state replaces the old one completely, so a key it
 *   doesn't mention is back to its default.
 * - Filter: whom a message is for, by name, type or tags (`toName=hello`).
 *   A device acts only on messages whose filter matches it, and on messages
 *   with no filter, which are for everyone.
 * - seq: the number on every state, always rising. The hub sends each state
 *   several times, and the page resends it now and then; seq lets the
 *   device take each state once, and never go back to an older one.
 * - Ack: the "got it" a device answers when a state asks for one (`ack=1`).
 * - Report: how things are now, like `pressed=1`. Sent when it changes,
 *   and again every few seconds, so a lost one is soon made up.
 * - Event: something that happened, once, like `pressed`. Sent again and
 *   again until the page answers that it has it.
 *
 * Why does newState() do so much? Because a sketch should only have to say
 * what makes it special: what to do with a state, what to report. The
 * rest, reading the radio, checking filters and seq, acking, sending and
 * resending, has to happen every loop on every device, so it happens inside
 * the one call every sketch makes anyway. report() and sendEvent() do it
 * too, so a device that never takes a state still keeps up.
 *
 * And why print to Serial? It's how a device on a cable talks, with no
 * radio, and its window for a person at a Serial Monitor. Each message it
 * sends goes out as a line of its own. Notes for people start with #,
 * which no message can contain, so anything reading the lines knows to
 * skip them. Messages typed in, one per line (like `seq=1&lit=1`), are
 * taken just like the radio's.
 *
 * The full rules: arduino/README.md and docs/MESSAGE_FORMAT.md.
 *
 * @example
 * SceneMachineDevice me;
 *
 * void setup() {
 *   me.setName("hello");
 *   me.begin();
 * }
 *
 * void loop() {
 *   if (me.newState()) {
 *     bool lit = me["lit"];
 *   }
 * }
 */

#pragma once

#include <Arduino.h>
#include "SceneMachineMessage.h"
#include "SceneMachineRadio.h"

// The longest name, type or list of tags a device stores.
#define SM_MAX_NAME 32
#define SM_MAX_TAGS 64

// How many keys a device can report, and the longest value of each.
#define SM_MAX_REPORTS 8
#define SM_MAX_REPORT_VALUE 32

// How long between report messages, at least, so a bouncing button can't
// flood the radio; and how often reports are sent again anyway.
#define SM_REPORT_GAP_MS 20
#define SM_REPORT_EVERY_MS 5000

// How many events wait for the page's answer, and how they're resent:
// every 250 ms for the first 2 seconds, then every 2 seconds.
#define SM_MAX_EVENTS 8
#define SM_EVENT_FAST_MS 250
#define SM_EVENT_FAST_FOR_MS 2000
#define SM_EVENT_SLOW_MS 2000

// How many radio packets wait their turn to go out. Past that, the oldest
// is dropped: reports and events are sent again anyway.
#define SM_SEND_QUEUE 4


/**
 * One device. A board is one device, so a sketch has one of these, called
 * `me`.
 */
class SceneMachineDevice {
 public:
  /**
   * The name the page calls this device, like "hello". Names are matched
   * exactly, capitals and all. Until pairing comes (ROADMAP.md), the name
   * set here is the device's name.
   *
   * @returns false if it isn't a valid name (letters, digits, . _ - only)
   */
  bool setName(const char *name);

  // What kind of device this is, like "led" or "lock".
  bool setType(const char *type);

  // Its tags, comma-separated, like "odd,over".
  bool setTags(const char *tags);

  /**
   * Starts the radio and the USB serial port, and prints this board's
   * name and MAC, so the page can be told about it.
   *
   * @returns false if the radio wouldn't start
   */
  bool begin();

  /**
   * Does the device's work, and says whether a new state arrived since the
   * last call. Call it every loop.
   *
   * @returns true once per new state; then read it with me["key"]
   */
  bool newState();

  /**
   * A value of the current state, missing if it hasn't one. It converts to
   * what it's assigned to: `bool lit = me["lit"];` (see SceneMachineMessage.h).
   */
  SceneMachineValue operator[](const char *key) const { return state_[key]; }

  // The current state: the newest message that was meant for this device.
  const SceneMachineMessage &state() const { return state_; }

  /**
   * Tells the page how something is now. Call it as often as you like: a
   * message goes out only when a value changes, and again every few seconds.
   *
   * @param key a key, like "pressed": a letter, then letters or digits
   * @returns false if the key or value can't be sent, or there are
   *   already SM_MAX_REPORTS keys
   */
  bool report(const char *key, bool value);
  bool report(const char *key, int value) { return report(key, (long)value); }
  bool report(const char *key, unsigned int value) {
    return report(key, (unsigned long)value);
  }
  bool report(const char *key, long value);
  bool report(const char *key, unsigned long value);
  bool report(const char *key, double value);
  bool report(const char *key, const char *value);

  /**
   * Tells the page something happened, once, like "solved". It's resent
   * until the page answers, up to SM_MAX_EVENTS at a time; past that, the
   * oldest is dropped.
   *
   * @returns false if the name isn't a valid word
   */
  bool sendEvent(const char *name);

 private:
  // A reported key, and its value as it goes into a message.
  struct Reported {
    char key[SM_MAX_KEY + 1];
    char value[SM_MAX_REPORT_VALUE + 1];
  };

  // A radio packet waiting its turn.
  struct Outgoing {
    bool toHub;                   // to hub_, or else to everyone
    uint8_t to[6];
    uint8_t len;
    char data[SM_MAX_MESSAGE];
  };

  // An event waiting for the page's got=.
  struct Waiting {
    bool used;
    char name[SM_MAX_NAME + 1];
    uint32_t es;
    uint32_t firstSentAt;
    uint32_t lastSentAt;
  };

  void work();
  void readRadio();
  void readSerial();
  void take(const char *text, size_t len, const uint8_t *from);
  bool meantForMe(const SceneMachineMessage &message) const;
  bool setReport(const char *key, const char *value);
  void sendReportsIfDue();
  void resendEvents();
  void sendEventLine(Waiting &event);
  void sendMessage(const char *message, size_t len, const uint8_t *to,
                   bool viaRadio = true);
  void sendNextPacket();

  char name_[SM_MAX_NAME + 1] = "";
  char type_[SM_MAX_NAME + 1] = "";
  char tags_[SM_MAX_TAGS + 1] = "";

  SceneMachineRadio radio_;
  bool radioOk_ = false;
  bool hubKnown_ = false;
  uint8_t hub_[6];                // where states come from, once heard

  SceneMachineMessage state_;
  SceneMachineMessage heard_;        // a message being looked at
  uint64_t lastSeq_ = 0;
  bool anySeq_ = false;
  bool fresh_ = false;            // a new state since newState() said so

  char typed_[SM_MAX_MESSAGE + 2];   // a line coming in over Serial
  size_t typedLen_ = 0;
  bool typedTooLong_ = false;

  Reported reports_[SM_MAX_REPORTS] = {};
  uint8_t reportCount_ = 0;
  bool reportsChanged_ = false;
  uint32_t reportSentAt_ = 0;

  Waiting events_[SM_MAX_EVENTS] = {};
  uint32_t nextEs_ = 0;

  Outgoing queue_[SM_SEND_QUEUE];
  uint8_t queueStart_ = 0;
  uint8_t queued_ = 0;
  bool sending_ = false;          // a packet is on its way
  uint32_t sentAt_ = 0;
};
