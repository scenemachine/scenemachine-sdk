/**
 * SceneMachineRadio8266.cpp: the radio on an ESP8266, behind the same
 * SceneMachineRadio as the ESP32's (SceneMachineRadio.h says why it's set
 * up as it is).
 *
 * The ESP8266 has ESP-NOW too, with older calls: each board takes a role
 * (ours are "combo", sending and receiving), peers are added with a role
 * and channel, and the callbacks get bare MACs, with no signal strength.
 * Its callbacks run between turns of loop(), never in the middle of it,
 * but the inbox is still guarded, by turning interrupts off for the few
 * instructions that touch it.
 */

#include "SceneMachineRadio.h"

#if defined(ESP8266)

#include <ESP8266WiFi.h>

extern "C" {
#include <espnow.h>
}

// 17 dBm, below the radio's ceiling of 20.5: an ESP8266 device is usually
// a bulb, where every bit of heat counts, and KAUF's own firmware lowers it
// too (to 14 on their bulbs).
#define SM_TX_POWER_DBM 17

static uint8_t BROADCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

// The inbox: a ring of slots, as on the ESP32.
static SceneMachinePacket inbox[SM_INBOX_SIZE];
static volatile uint8_t head = 0;
static volatile uint8_t tail = 0;
static volatile uint32_t droppedCount = 0;

static volatile bool finished = false;
static volatile bool finishedOk = false;


// The radio heard a packet: into the inbox, dropping the oldest if full.
static void onReceive(uint8_t *from, uint8_t *data, uint8_t len) {
  if (len == 0) return;
  uint32_t now = micros();
  noInterrupts();
  uint8_t next = (head + 1) % SM_INBOX_SIZE;
  if (next == tail) {
    tail = (tail + 1) % SM_INBOX_SIZE;
    droppedCount = droppedCount + 1;
  }
  SceneMachinePacket &slot = inbox[head];
  memcpy(slot.from, from, 6);
  slot.rssi = 0;                  // the ESP8266 doesn't say
  slot.at = now;
  slot.len = len > SM_MAX_PACKET ? SM_MAX_PACKET : len;
  memcpy(slot.data, data, slot.len);
  head = next;
  interrupts();
}


// The radio finished a packet: status 0 is success.
static void onSent(uint8_t *to, uint8_t status) {
  (void)to;
  noInterrupts();
  finished = true;
  finishedOk = status == 0;
  interrupts();
}


bool SceneMachineRadio::begin(uint8_t channel, bool slowBroadcasts,
                              bool externalAntenna) {
  (void)slowBroadcasts;           // only the hub, which is always an ESP32
  (void)externalAntenna;
  channel_ = channel;
  // No network to join, so it's told not to look for one: the radio is
  // for ESP-NOW alone.
  WiFi.persistent(false);
  WiFi.setAutoConnect(false);
  WiFi.setAutoReconnect(false);
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  wifi_station_set_auto_connect(false);
  WiFi.setSleepMode(WIFI_NONE_SLEEP);
  WiFi.setOutputPower(SM_TX_POWER_DBM);
  wifi_set_channel(channel);
  if (esp_now_init() != 0) return false;
  esp_now_set_self_role(ESP_NOW_ROLE_COMBO);
  esp_now_register_recv_cb(onReceive);
  esp_now_register_send_cb(onSent);
  return esp_now_add_peer(BROADCAST, ESP_NOW_ROLE_COMBO, channel, nullptr,
                          0) == 0;
}


bool SceneMachineRadio::send(const uint8_t *to, const uint8_t *data,
                             size_t len) {
  if (len == 0 || len > SM_MAX_PACKET) return false;
  if (to && !addPeer(to)) return false;
  noInterrupts();
  finished = false;
  interrupts();
  uint8_t *address = to ? (uint8_t *)to : BROADCAST;
  return esp_now_send(address, (uint8_t *)data, len) == 0;
}


bool SceneMachineRadio::sendDone(bool &ok) {
  bool done = false;
  noInterrupts();
  if (finished) {
    finished = false;
    ok = finishedOk;
    done = true;
  }
  interrupts();
  return done;
}


bool SceneMachineRadio::receive(SceneMachinePacket &out) {
  bool got = false;
  noInterrupts();
  if (tail != head) {
    out = inbox[tail];
    tail = (tail + 1) % SM_INBOX_SIZE;
    got = true;
  }
  interrupts();
  return got;
}


uint32_t SceneMachineRadio::dropped() {
  return droppedCount;
}


void SceneMachineRadio::mac(uint8_t out[6]) {
  WiFi.macAddress(out);
}


// As on the ESP32: add a MAC before sending to it, forgetting the oldest
// when the list is full.
bool SceneMachineRadio::addPeer(const uint8_t mac[6]) {
  uint8_t *address = (uint8_t *)mac;
  if (esp_now_is_peer_exist(address) > 0) return true;
  if (peerCount_ == SM_MAX_PEERS) {
    esp_now_del_peer(peers_[0]);
    memmove(peers_[0], peers_[1], (SM_MAX_PEERS - 1) * 6);
    peerCount_--;
  }
  if (esp_now_add_peer(address, ESP_NOW_ROLE_COMBO, channel_, nullptr, 0) !=
      0) {
    return false;
  }
  memcpy(peers_[peerCount_++], mac, 6);
  return true;
}

#endif
