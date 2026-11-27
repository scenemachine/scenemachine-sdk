/**
 * SceneMachineRadio.h: the ESP-NOW radio, set up the way Scene Machine
 * uses it.
 *
 * A few words first:
 * - ESP-NOW: a radio protocol built into every ESP32. It sends packets of
 *   up to 250 bytes straight from board to board, with no Wi-Fi network.
 * - MAC: a board's hardware address, six bytes, written AA:BB:CC:DD:EE:FF.
 *   It's how one board sends to another.
 * - Broadcast: a packet every board in range hears. Unicast: a packet for
 *   one MAC, which that board's radio answers with an automatic "got it"
 *   (the radio's ack), so the sender learns whether it arrived.
 * - Peer: ESP-NOW only sends to MACs it has been told about first. This
 *   class adds them as needed and forgets the oldest when the list is full.
 * - Channel: the slice of the 2.4 GHz band the radio sits on. Every board
 *   in a room has to be on the same one.
 *
 * Why a class of its own? The settings here took a lot of testing to find
 * (docs/ARCHITECTURE.md, "What we measured"): full transmit power, power
 * saving off, and broadcasts from the hub at the slowest, longest-reaching
 * rate. The hub and every device need the same ones, so they live in one
 * place instead of being copied into each sketch.
 *
 * And why the "inbox"? ESP-NOW hands each received packet to a function
 * (a callback) that runs on the radio's own task, at any moment, even in
 * the middle of loop(). Doing real work there is risky: printing could
 * stall the radio, and loop() could read half-written data. So the callback
 * only copies the packet into a small ring of slots, guarded by a lock, and
 * loop() takes them out later with receive(). If loop() falls behind and
 * the ring fills, the oldest packet is dropped and counted (dropped()),
 * never the newest.
 */

#pragma once

#include <Arduino.h>

// The largest packet ESP-NOW sends.
#define SM_MAX_PACKET 250

// How many received packets wait for loop() before the oldest is dropped.
#define SM_INBOX_SIZE 16

// How many unicast peers are kept before the oldest is forgotten.
#define SM_MAX_PEERS 16


/**
 * One packet the radio heard.
 */
struct SceneMachinePacket {
  uint8_t from[6];                // the sender's MAC
  int8_t rssi;                    // signal strength, in dBm (-30 is strong)
  uint32_t at;                    // when it arrived, in micros()
  uint8_t len;
  uint8_t data[SM_MAX_PACKET];
};


/**
 * The radio. There is only one per board, so every board has one instance
 * (`SceneMachineRadio radio;`), and only one may be begun.
 */
class SceneMachineRadio {
 public:
  /**
   * Starts the radio.
   *
   * @param channel the Wi-Fi channel, 1 to 13
   * @param slowBroadcasts send broadcasts at 1 Mbps, for range (the hub)
   * @param externalAntenna on a XIAO ESP32-C6, use the antenna socket
   *   instead of the antenna on the board; ignored on other boards
   * @returns false if ESP-NOW wouldn't start
   */
  bool begin(uint8_t channel, bool slowBroadcasts = false,
             bool externalAntenna = false);

  /**
   * Hands one packet to the radio. Only one packet is on its way at a time:
   * wait for sendDone() before sending the next.
   *
   * @param to a MAC, or nullptr to broadcast
   * @returns false if the radio refused it (for example, it was busy)
   */
  bool send(const uint8_t *to, const uint8_t *data, size_t len);

  /**
   * Whether the last packet has finished sending, and if so how it went.
   * For a unicast, ok means the other board's radio acked it; a broadcast
   * is always ok once it's out.
   *
   * @returns true once per packet, when it's finished
   */
  bool sendDone(bool &ok);

  /**
   * Takes the oldest packet heard, if any.
   *
   * @returns false if nothing is waiting
   */
  bool receive(SceneMachinePacket &out);

  // How many packets were dropped because the inbox was full.
  uint32_t dropped();

  // This board's MAC.
  void mac(uint8_t out[6]);

  // The channel passed to begin().
  uint8_t channel() { return channel_; }

  /**
   * Writes a MAC as AA:BB:CC:DD:EE:FF, plus an ending zero.
   *
   * @param out at least 18 bytes
   */
  static void formatMac(const uint8_t mac[6], char *out);

  /**
   * Reads a MAC written AA:BB:CC:DD:EE:FF (either case).
   *
   * @returns false if it isn't one
   */
  static bool parseMac(const char *text, size_t len, uint8_t out[6]);

 private:
  bool addPeer(const uint8_t mac[6]);

  uint8_t channel_ = 1;
  uint8_t peers_[SM_MAX_PEERS][6];
  uint8_t peerCount_ = 0;
};
