/**
 * SceneMachineSign.h: signed messages, so a paired device takes orders
 * only from its own room (docs/SECURITY.md, level 2).
 *
 * A few words:
 * - Room key: 32 random bytes the hub makes, and gives each device it
 *   pairs. Only they have it.
 * - Signature: a tag worked out from a message's exact text and the room
 *   key, put on the end as `&sig=XXXXXXXX`. Change one character, or sign
 *   with another key, and the tag is wrong. It's the first 6 bytes of an
 *   HMAC-SHA256, written as 8 characters.
 * - Counter: `&ctr=N` before the signature, a number each sender only
 *   counts up, so a message recorded and played back is seen to be old.
 *   States don't need one: their `seq` already does this.
 * - Key exchange: how the room key reaches a device with nobody listening
 *   able to learn it. Each side makes an X25519 key pair and sends the
 *   public half; from the other's public key and its own private one,
 *   each works out the same shared secret, which locks the room key on
 *   its way.
 *
 * On an ESP32 the math is mbedTLS's, on an ESP8266 BearSSL's: both come
 * with the chip's Arduino core, and give the same answers.
 *
 * Why at the end of the message, and outside the 195 characters? So the
 * message itself is untouched: the signature and counter ride in the
 * rest of the radio's 250-byte packet, and are checked and taken off
 * before the message is read. The message format and its parser don't
 * change at all.
 */

#pragma once

#include <stddef.h>
#include <stdint.h>

#if defined(ESP32)
#include <mbedtls/ecdh.h>
#endif

// The room key, in bytes.
#define SM_KEY_SIZE 32

// A signature's characters, and an X25519 public key's, in a message.
#define SM_SIG_CHARS 8
#define SM_PUBLIC_KEY_CHARS 43

// The most a signature and counter add to a message: "&ctr=" and 12
// digits, then "&sig=" and the tag.
#define SM_SIGNED_EXTRA 30


// Random bytes, and a random number, from the chip's own generator.
void sceneMachineRandomBytes(uint8_t *out, size_t len);
uint32_t sceneMachineRandom();


/**
 * The parts of a message as it arrived: where its signature and counter
 * were, if it had them.
 */
struct SceneMachineSigned {
  size_t bodyLen = 0;     // the message itself, without ctr and sig
  size_t signedLen = 0;   // what the signature covers: body and ctr
  bool hasSig = false;
  bool hasCtr = false;
  uint64_t ctr = 0;
};


/**
 * Finds a message's counter and signature, if it ends with them.
 *
 * @param text the message as it arrived
 * @param len its length
 * @param out where they are
 */
void sceneMachineSplitSigned(const char *text, size_t len,
                             SceneMachineSigned &out);

/**
 * Signs a message in place: adds `&ctr=N` (if withCtr) and `&sig=...`.
 *
 * @param size the room in text, with its ending zero
 * @returns the new length, or 0 if it wouldn't fit
 */
size_t sceneMachineSign(const uint8_t key[SM_KEY_SIZE], char *text,
                        size_t len, size_t size, bool withCtr,
                        uint64_t ctr);

// Whether a split message's signature is right for this key.
bool sceneMachineVerify(const uint8_t key[SM_KEY_SIZE], const char *text,
                        const SceneMachineSigned &parts);

/**
 * Writes bytes in URL-safe base64 with no padding, as a message can carry
 * them, with an ending zero; returns the length.
 */
size_t sceneMachineBase64(const uint8_t *bytes, size_t len, char *out);

/**
 * Reads URL-safe base64 back into bytes.
 *
 * @returns false if it isn't exactly `len` bytes of it
 */
bool sceneMachineUnbase64(const char *text, size_t textLen, uint8_t *out,
                          size_t len);


/**
 * One side of a key exchange: an X25519 key pair, kept until the shared
 * secret is worked out.
 */
class SceneMachineKeyExchange {
 public:
  SceneMachineKeyExchange();
  ~SceneMachineKeyExchange();

  /**
   * Makes a new key pair. Takes about a tenth of a second.
   *
   * @param publicKey SM_PUBLIC_KEY_CHARS + 1 characters, for the public
   *   half as a message carries it
   * @returns false if it couldn't
   */
  bool start(char *publicKey);

  /**
   * Works out the key that locks the room key, from the other side's
   * public key: SHA-256 of the shared secret and "sm-pair".
   *
   * @returns false if the public key isn't one
   */
  bool lockKey(const char *theirPublicKey, size_t len,
               uint8_t out[SM_KEY_SIZE]);

 private:
#if defined(ESP32)
  mbedtls_ecdh_context ecdh_;
#else
  uint8_t private_[32];
#endif
  bool started_ = false;
};
