/**
 * SceneMachineUpdate.h: taking new firmware, a piece at a time, and
 * switching to it only once it has all arrived and checks out
 * (docs/MESSAGE_FORMAT.md, "Firmware updates"; docs/SECURITY.md).
 *
 * A few words:
 * - Image: a whole firmware, as the Arduino IDE builds it (a .bin; on the
 *   ESP8266, a .bin.gz, which its updater unpacks itself).
 * - Firmware name: what a sketch says it is, like "kauf-bulb"
 *   (SceneMachineDevice::setFirmware()). An image is for one firmware
 *   name and one board, and a device takes only its own.
 * - Publisher: whoever builds and signs images, with a private key only
 *   they have. A device holds the public half (ours by default,
 *   SM_PUBLISHER_KEY) and takes an image only if it's signed with it.
 * - Statement: what the publisher signs, `sm-fw|<name>|<board>|<version>|
 *   <size>|<image's SHA-256>` (arduino/tools/sign_image.py), so the device
 *   can check the signature before any of the image arrives, and the image
 *   against the SHA-256 as it does.
 * - Chunk: one radio packet of the image, SM_UPDATE_CHUNK bytes at most,
 *   with where it goes.
 * - Probation: on the ESP32, a new image's first start. If it doesn't run
 *   SM_PROBATION_MS with the radio started (it crashes, or hangs), the
 *   chip goes back to the image before at the next start.
 *
 * Why so careful? Every other defense (signed messages, pairing) lives in
 * the firmware, so an image that isn't ours would undo them all at once.
 * And a device switching to half an image would never start again. So the
 * new image is written beside the running one, and only switched to when
 * every byte is there, its SHA-256 matches, and the signature over it is
 * the publisher's. The ESP8266 has no room to keep the old image after
 * switching, so a genuine image with a bug is its one risk; a KAUF bulb
 * has rescue mode for that.
 */

#pragma once

#include <Arduino.h>

// The first byte of a radio packet that carries a chunk (a message is
// text, and never starts with it).
#define SM_UPDATE_PACKET 0x01

// The most image bytes in one chunk: a packet is the 0x01, 4 bytes of
// where it goes (least significant first), then these.
#define SM_UPDATE_CHUNK 240

// How long a new image has to run, with the radio started, to be kept.
#define SM_PROBATION_MS 30000

// The longest firmware name.
#define SM_MAX_FIRMWARE_NAME 20

// How many chunks between the device's `upd=have` answers.
#define SM_UPDATE_ANSWER_EVERY 16

// How long an update can go without a chunk before it's given up.
#define SM_UPDATE_IDLE_MS 60000

// Our publisher key, the public half: what a device trusts by default.
extern const uint8_t SM_PUBLISHER_KEY[65];


/**
 * Whether a signature is the publisher's, over some text: ECDSA P-256
 * over its SHA-256.
 *
 * @param publicKey 65 bytes: 0x04, then x and y
 * @param signature 64 bytes: r, then s
 */
bool sceneMachineVerifySignature(const uint8_t publicKey[65],
                                 const char *text, size_t len,
                                 const uint8_t signature[64]);

/**
 * Keeps a new ESP32 image once it has run SM_PROBATION_MS with the radio
 * started; call it every loop (SceneMachineDevice and SceneMachineHub
 * do). On the ESP8266 it does nothing.
 */
void sceneMachineProbation(bool radioOk);

/**
 * Compares two versions, like "0.2.10" and "0.3": by each number in turn.
 *
 * @returns less than 0, 0, or more than 0, as strcmp()
 */
int sceneMachineCompareVersions(const char *a, const char *b);


/**
 * One update, from its start message to the switch. A device or hub has
 * one, and feeds it what arrives.
 */
class SceneMachineUpdate {
 public:
  /**
   * What the firmware running now is, so an image can be checked against
   * it. Without a name, no update is taken.
   */
  void setFirmware(const char *name, const char *version);

  // The publisher key to trust, 65 bytes (kept, not copied).
  void setPublisherKey(const uint8_t *key) { publisherKey_ = key; }

  /**
   * The update's start: what the image is. Any update under way is
   * dropped, unless this is the same image again, which carries on.
   *
   * @param downgrade an older version may come (only its own hub asks)
   * @returns nullptr if it can go on (once the signature comes), or why
   *   not: "name", "board", "older", "busy"
   */
  const char *start(const char *name, size_t nameLen, const char *board,
                    size_t boardLen, const char *version, size_t versionLen,
                    uint32_t size, const char *sha, size_t shaLen,
                    bool downgrade);

  /**
   * The publisher's signature over the start's statement. If it's right,
   * room for the image is made, and chunks are taken.
   *
   * @returns nullptr if it's under way, or why not: "sig", "size",
   *   "flash", "start"
   */
  const char *sign(const char *signature, size_t len);

  /**
   * One chunk. Only the next one in order is taken; any other is ignored,
   * and answering with have() is how the sender learns where to go on.
   * The last one is checked before it's written: if the image's SHA-256
   * isn't the one signed, it's never complete, and the update is given up.
   *
   * @returns 1 if it was the next one, 0 if it was ignored, -1 if the
   *   update failed (why() says why: "hash", "flash")
   */
  int take(uint32_t offset, const uint8_t *data, size_t len);

  /**
   * Switches to the new image at the next start. Call it once done() is
   * true.
   *
   * @returns nullptr if it's ready, or why not: "flash"
   */
  const char *finish();

  // Why the update last failed.
  const char *why() const { return why_; }

  // Gives the update up, and frees what it took.
  void cancel();

  // Gives the update up if nothing has come for SM_UPDATE_IDLE_MS.
  void checkIdle();

  bool active() const { return active_; }
  bool done() const { return active_ && have_ == size_; }
  uint32_t have() const { return have_; }

  // How far along the update is, 0 to 1, or -1 if none is under way.
  float progress() const;

  const char *firmwareName() const { return name_; }

 private:
  char name_[SM_MAX_FIRMWARE_NAME + 1] = "";
  char version_[33] = "";
  const uint8_t *publisherKey_ = SM_PUBLISHER_KEY;

  // The update under way, or waiting for its signature.
  char statement_[160] = "";
  size_t statementLen_ = 0;
  uint8_t sha_[32] = {};
  uint32_t size_ = 0;
  uint32_t have_ = 0;
  bool started_ = false;        // the start came; the signature is awaited
  bool active_ = false;         // signed, and taking chunks
  uint32_t lastAt_ = 0;
  void *hash_ = nullptr;        // the SHA-256 so far
  const char *why_ = "";
};
