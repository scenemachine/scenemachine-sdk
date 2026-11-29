/**
 * SceneMachineRadio.cpp: how the radio is set up, and the inbox.
 *
 * See SceneMachineRadio.h for the words and the why. Two things here run
 * on the radio's own task, not in loop(): onReceive() and onSent(). They
 * touch only the variables below, and only while holding `lock`, a
 * spinlock the ESP32 provides for sharing data between tasks.
 */

#include "SceneMachineRadio.h"

// The ESP8266's radio is in SceneMachineRadio8266.cpp; the MAC helpers at
// the end of this file are for both.
#if defined(ESP32)

#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>

// 20 dBm, the radio's ceiling, in the quarter-dBm steps the call expects.
#define SM_TX_POWER 80

static const uint8_t BROADCAST[6] = {
  0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
};

static portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;

// The inbox: a ring of slots. head is where the next packet goes, tail
// the oldest one waiting. Equal means empty.
static SceneMachinePacket inbox[SM_INBOX_SIZE];
static volatile uint8_t head = 0;
static volatile uint8_t tail = 0;
static volatile uint32_t droppedCount = 0;

// How the last packet went, set by onSent() when the radio is done with it.
static volatile bool finished = false;
static volatile bool finishedOk = false;


/**
 * The radio heard a packet: copy it into the inbox, dropping the oldest
 * if it's full. Runs on the radio's task.
 */
static void onReceive(const esp_now_recv_info_t *info, const uint8_t *data,
                      int len) {
  if (len <= 0) return;
  uint32_t now = micros();
  portENTER_CRITICAL(&lock);
  uint8_t next = (head + 1) % SM_INBOX_SIZE;
  if (next == tail) {
    tail = (tail + 1) % SM_INBOX_SIZE;   // full: forget the oldest
    droppedCount = droppedCount + 1;
  }
  SceneMachinePacket &slot = inbox[head];
  memcpy(slot.from, info->src_addr, 6);
  slot.rssi = info->rx_ctrl ? info->rx_ctrl->rssi : 0;
  slot.at = now;
  slot.len = len > SM_MAX_PACKET ? SM_MAX_PACKET : len;
  memcpy(slot.data, data, slot.len);
  head = next;
  portEXIT_CRITICAL(&lock);
}


/**
 * The radio finished a packet. Runs on the radio's task.
 */
static void onSent(const esp_now_send_info_t *info,
                   esp_now_send_status_t status) {
  portENTER_CRITICAL(&lock);
  finished = true;
  finishedOk = status == ESP_NOW_SEND_SUCCESS;
  portEXIT_CRITICAL(&lock);
}


/**
 * On a XIAO ESP32-C6, chooses the antenna: GPIO3 low powers its RF
 * switch, then GPIO14 picks the board's own antenna (low) or the socket
 * (high). Other boards have one antenna, so this does nothing there.
 */
static void chooseAntenna(bool external) {
#if defined(ARDUINO_XIAO_ESP32C6)
  pinMode(3, OUTPUT);
  digitalWrite(3, LOW);
  delay(100);
  pinMode(14, OUTPUT);
  digitalWrite(14, external ? HIGH : LOW);
#else
  (void)external;
#endif
}


bool SceneMachineRadio::begin(uint8_t channel, bool slowBroadcasts,
                              bool externalAntenna) {
  channel_ = channel;
  chooseAntenna(externalAntenna);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  esp_wifi_set_ps(WIFI_PS_NONE);
  esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_max_tx_power(SM_TX_POWER);
  if (esp_now_init() != ESP_OK) return false;
  esp_now_register_recv_cb(onReceive);
  esp_now_register_send_cb(onSent);

  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, BROADCAST, 6);
  peer.channel = channel;
  if (esp_now_add_peer(&peer) != ESP_OK) return false;

  // Why 1 Mbps? The slowest rate is the hardest to lose: in our tests it
  // reached farther, through more walls, than the default. Only the hub's
  // broadcasts need it; devices answer at the default rate.
  if (slowBroadcasts) {
    esp_now_rate_config_t rate = {};
    rate.phymode = WIFI_PHY_MODE_11B;
    rate.rate = WIFI_PHY_RATE_1M_L;
    esp_now_set_peer_rate_config(BROADCAST, &rate);
  }
  return true;
}


bool SceneMachineRadio::send(const uint8_t *to, const uint8_t *data,
                             size_t len) {
  if (len == 0 || len > SM_MAX_PACKET) return false;
  if (to && !addPeer(to)) return false;
  portENTER_CRITICAL(&lock);
  finished = false;
  portEXIT_CRITICAL(&lock);
  return esp_now_send(to ? to : BROADCAST, data, len) == ESP_OK;
}


bool SceneMachineRadio::sendDone(bool &ok) {
  bool done = false;
  portENTER_CRITICAL(&lock);
  if (finished) {
    finished = false;
    ok = finishedOk;
    done = true;
  }
  portEXIT_CRITICAL(&lock);
  return done;
}


bool SceneMachineRadio::receive(SceneMachinePacket &out) {
  bool got = false;
  portENTER_CRITICAL(&lock);
  if (tail != head) {
    out = inbox[tail];
    tail = (tail + 1) % SM_INBOX_SIZE;
    got = true;
  }
  portEXIT_CRITICAL(&lock);
  return got;
}


uint32_t SceneMachineRadio::dropped() {
  return droppedCount;
}


void SceneMachineRadio::mac(uint8_t out[6]) {
  esp_wifi_get_mac(WIFI_IF_STA, out);
}


/**
 * Makes sure ESP-NOW knows a MAC before sending to it. The list of peers
 * is short, so when it's full the one added longest ago is forgotten; it's
 * added again if it's ever needed.
 */
bool SceneMachineRadio::addPeer(const uint8_t mac[6]) {
  if (esp_now_is_peer_exist(mac)) return true;
  if (peerCount_ == SM_MAX_PEERS) {
    esp_now_del_peer(peers_[0]);
    memmove(peers_[0], peers_[1], (SM_MAX_PEERS - 1) * 6);
    peerCount_--;
  }
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = channel_;
  if (esp_now_add_peer(&peer) != ESP_OK) return false;
  memcpy(peers_[peerCount_++], mac, 6);
  return true;
}

#endif


void SceneMachineRadio::formatMac(const uint8_t mac[6], char *out) {
  snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}


/**
 * The value of one hex digit, or -1.
 */
static int hexDigit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}


bool SceneMachineRadio::parseMac(const char *text, size_t len,
                                 uint8_t out[6]) {
  if (len != 17) return false;
  for (int i = 0; i < 6; i++) {
    int hi = hexDigit(text[i * 3]);
    int lo = hexDigit(text[i * 3 + 1]);
    if (hi < 0 || lo < 0) return false;
    if (i < 5 && text[i * 3 + 2] != ':') return false;
    out[i] = hi * 16 + lo;
  }
  return true;
}
