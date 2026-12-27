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
 * - Nickname: the name every board has from the start, made from its MAC,
 *   like `cheerful-coral-ghost` (SceneMachineNames.h).
 * - Pairing: the page claiming a device for its room. A paired device
 *   remembers its hub, and from then on takes states and settings from
 *   that hub only, so the room next door can't drive it by mistake.
 * - Setting: something about the device the page can change and the device
 *   keeps, like its name, its tags or a strip's length. The sketch gives
 *   each one's default; what the page sets wins.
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
#include "SceneMachineNames.h"
#include "SceneMachineSign.h"
#include "SceneMachineRadio.h"
#include "SceneMachineUpdate.h"

// The library's version, in a device's answer to `who`.
#define SM_LIBRARY_VERSION "0.5.0"

// The longest name, type, room or list of tags a device stores.
#define SM_MAX_NAME 32
#define SM_MAX_TAGS 64

// How many settings a device can have, counting its name and tags, and the
// longest value of each.
#define SM_MAX_SETTINGS 12
#define SM_MAX_SETTING_VALUE 64

// How long a blink lasts.
#define SM_BLINK_MS 3000

// Quick switch-ons below this are shown (switchOns()); the fifth resets.
#define SM_RESET_BOOTS_SHOWN 5

// Switched on SM_RESET_BOOTS_SHOWN times in a row, each for less than this,
// a device forgets its room (SceneMachineDevice.cpp says more).
#define SM_RESET_WINDOW_MS 10000

// How long a device may wait to answer `who`, at most. Each waits a random
// part of it, so a room full of devices doesn't answer all at once.
#define SM_WHO_SPREAD_MS 1000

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
#define SM_SEND_QUEUE 6


/**
 * One device. A board is one device, so a sketch has one of these, called
 * `me`.
 */
class SceneMachineDevice {
 public:
  /**
   * The name the page calls this device, like "hello", until the page
   * gives it one of its own. Names are matched exactly, capitals and all.
   * With none, it goes by its nickname.
   *
   * @returns false if it isn't a valid name (letters, digits, . _ - only)
   */
  bool setName(const char *name);

  // What kind of device this is, like "led" or "lock". Only the sketch
  // sets this: it's what the board is built to be.
  bool setType(const char *type);

  // Its tags, comma-separated, like "odd,over", until the page sets some.
  bool setTags(const char *tags);

  /**
   * The sketch's own version, like "0.2.1", in the device's answer to
   * `who` and on the setup page, so it's plain which build a device runs.
   *
   * @returns false if it isn't a word (letters, digits, . _ -)
   */
  bool setFirmware(const char *version);

  /**
   * The firmware's name and version, like ("kauf-bulb", "0.3.0"). With a
   * name, the device can be updated over the radio, with images built for
   * that name and its board, signed by its publisher
   * (SceneMachineUpdate.h).
   *
   * @param name a word, at most SM_MAX_FIRMWARE_NAME characters
   * @returns false if either isn't a word, or the name is too long
   */
  bool setFirmware(const char *name, const char *version);

  /**
   * The publisher key to trust for updates, in place of ours: the 65 bytes
   * `arduino/tools/sign_image.py --public` prints for your own key. Kept,
   * not copied, so pass something that lasts (a const array).
   */
  void setPublisherKey(const uint8_t *key) { update_.setPublisherKey(key); }

  /**
   * On a XIAO ESP32-C6, use the antenna socket instead of the antenna on
   * the board (SceneMachineRadio::begin()). Call it before begin(); other
   * boards ignore it.
   */
  void setExternalAntenna(bool external) { externalAntenna_ = external; }

  /**
   * How far an update over the radio has got, 0 to 1, or -1 if none is
   * under way. SceneMachineLeds and SceneMachineLight show it by
   * themselves: dark blue rising to bright cyan.
   */
  float updateProgress() const { return update_.progress(); }

  /**
   * Adds a setting the page can change, with the sketch's default, like
   * `me.addSetting("threshold", 40)`. The setup page lists it, and what
   * it's set to there is kept in flash and wins over the default.
   *
   * @param key a letter, then letters or digits, at most 12
   * @param value the default: a number, or letters, digits, . _ - and
   *   commas for a list
   * @returns false if the key or value can't be used, or there are
   *   already SM_MAX_SETTINGS
   */
  bool addSetting(const char *key, const char *value);
  bool addSetting(const char *key, long value);
  bool addSetting(const char *key, int value) {
    return addSetting(key, (long)value);
  }

  /**
   * A setting's value now, or missing if there's no such setting. It
   * converts like a state's values: `long t = me.setting("threshold");`.
   */
  SceneMachineValue setting(const char *key) const;

  // A number that goes up whenever a setting changes, so code that keeps
  // its own copy of one knows to look again.
  uint32_t settingsVersion() const { return settingsVersion_; }

  // Whether the page asked this device to blink, so a person can see which
  // one it is. SceneMachineLeds flashes by itself; another device can
  // light or buzz something while this is true.
  bool blinking() const;

  // Whether a page has paired this device with its room.
  bool paired() const { return paired_; }

  /**
   * Whether this start was the fifth of five quick power cycles, so the
   * device has just forgotten its room. A device with a way to be rescued,
   * like a bulb's setup Wi-Fi, can offer it now.
   */
  bool justReset() const { return justReset_; }

  /**
   * How many quick switch-ons in a row this start makes, 1 to 4, or 0 if
   * it isn't one (a crash, or the fifth, which is justReset()). A device
   * can show it, so a person switching it on and off sees each one count.
   */
  uint8_t switchOns() const {
    return switchOns_ < SM_RESET_BOOTS_SHOWN ? switchOns_ : 0;
  }

  // The name the page calls it by now.
  const char *name() const { return settings_[0].value; }

  // Its made-up name, from its MAC, like "cheerful-coral-ghost".
  const char *nickname() const { return nickname_; }

  /**
   * Starts the radio and the USB serial port, reads the settings and
   * pairing kept in flash, and prints this board's name and MAC.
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

  // A setting, now and as the sketch gave it.
  struct Setting {
    char key[SM_MAX_KEY + 1];
    char value[SM_MAX_SETTING_VALUE + 1];
    char fallback[SM_MAX_SETTING_VALUE + 1];
  };

  // A radio packet waiting its turn.
  struct Outgoing {
    bool toHub;                   // to hub_, or else to everyone
    uint8_t to[6];
    uint8_t len;
    char data[SM_MAX_PACKET];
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
  void takeUpdate(const uint8_t *from);
  void takeChunk(const SceneMachinePacket &packet);
  void answerUpdate(const char *what, const char *why = nullptr);
  void takeCommand(const char *text, const SceneMachineSigned &parts,
                   const uint8_t *from, bool trusted);
  void takePairing(const char *text, const SceneMachineSigned &parts,
                   const uint8_t *from);
  bool freshFromHub(const SceneMachineSigned &parts, bool keep);
  uint64_t nextCtr();
  bool meantForMe(const SceneMachineMessage &message) const;
  bool hasTag(const char *tag, size_t len) const;
  Setting *findSetting(const char *key);
  const Setting *findSetting(const char *key) const;
  bool changeSetting(Setting &setting, const char *value, size_t len);
  void useKept(Setting &setting);
  void keepSettings();
  void forget();
  void answerWho(const uint8_t *to);
  void sendSettings(const uint8_t *to);
  bool setReport(const char *key, const char *value);
  void sendReportsIfDue();
  void resendEvents();
  void sendEventLine(Waiting &event);
  void sendMessage(const char *message, size_t len, const uint8_t *to,
                   bool viaRadio = true);
  void sendNextPacket();

  char type_[SM_MAX_NAME + 1] = "";
  char firmware_[SM_MAX_NAME + 1] = "";
  char nickname_[SM_MAX_NICKNAME + 1] = "";
  bool began_ = false;

  // name and tags are always the first two.
  Setting settings_[SM_MAX_SETTINGS] = {{"name", "", ""}, {"tags", "", ""}};
  uint8_t settingCount_ = 2;
  uint32_t settingsVersion_ = 0;
  char kept_[SM_MAX_SETTINGS * (SM_MAX_KEY + SM_MAX_SETTING_VALUE + 2)] = "";

  bool paired_ = false;
  uint8_t pairedHub_[6];
  char room_[SM_MAX_NAME + 1] = "";
  uint8_t key_[SM_KEY_SIZE] = {};   // the room key, once paired
  uint64_t lastHubCtr_ = 0;       // the hub's last counter taken
  uint64_t ctrNext_ = 0;          // this device's own counter
  uint64_t ctrHigh_ = 0;          // how far it's set aside in flash
  bool bootsCleared_ = false;
  bool justReset_ = false;
  uint8_t switchOns_ = 0;
  bool signingAnyway_ = false;    // signing its last answer, while unpairing

  // The key exchange, while in no room: its public key goes in `iam`.
  SceneMachineKeyExchange keyExchange_;
  char pk_[SM_PUBLIC_KEY_CHARS + 1] = "";
  bool pkReady_ = false;

  uint32_t blinkUntil_ = 0;
  uint64_t lastWho_ = 0;
  bool anyWho_ = false;
  bool whoDue_ = false;           // an answer to `who` is waiting
  uint32_t whoAt_ = 0;            // millis() when it's due
  bool whoViaRadio_ = false;
  uint8_t whoTo_[6];

  SceneMachineUpdate update_;
  uint8_t updateFrom_[6] = {};    // who's sending the update
  uint16_t chunksSince_ = 0;      // since the last upd=have
  uint32_t updateAnsweredAt_ = 0;
  uint32_t restartAt_ = 0;        // once a new image is ready

  SceneMachineRadio radio_;
  bool radioOk_ = false;
  bool externalAntenna_ = false;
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
