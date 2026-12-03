/*
 * Spoofer: a test tool that plays the attacker, for security_test.py
 * (docs/SECURITY.md, level 2).
 *
 * Someone with an ESP32 can hear a room's broadcasts, take any MAC they
 * like (the hub's, or a device's), and send whatever they like. This
 * sketch does exactly that, so the tests can check a room shrugs it off.
 * It isn't part of the library; it only uses the ESP32's own ESP-NOW.
 * Over Serial (115200, newline):
 *
 *   mac AA:BB:CC:DD:EE:FF   take this MAC
 *   send * <text>           broadcast the text, as it is
 *   send AA:..:FF <text>    send it to one board
 *   sendhex <* or MAC> <hex> send these bytes, as they are (a firmware
 *                           chunk, say, which isn't text)
 *
 * It prints every packet it hears: `heard <from> <text>`. With the hub's
 * MAC, that includes what devices send the hub.
 */
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_now.h>

static volatile bool got = false;
static char heardText[251];
static uint8_t heardFrom[6];
static int heardLen = 0;

static void onRecv(const esp_now_recv_info_t *info, const uint8_t *data,
                   int len) {
  if (got) return;
  memcpy(heardFrom, info->src_addr, 6);
  heardLen = len > 250 ? 250 : len;
  memcpy(heardText, data, heardLen);
  heardText[heardLen] = 0;
  got = true;
}

static bool parseMac(const char *t, uint8_t out[6]) {
  unsigned v[6];
  if (sscanf(t, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4],
             &v[5]) != 6) return false;
  for (int i = 0; i < 6; i++) out[i] = v[i];
  return true;
}

static void startRadio(const uint8_t *mac) {
  esp_now_deinit();
  esp_wifi_stop();
  if (mac) esp_wifi_set_mac(WIFI_IF_STA, mac);
  esp_wifi_start();
  esp_wifi_set_channel(1, WIFI_SECOND_CHAN_NONE);
  esp_now_init();
  esp_now_register_recv_cb(onRecv);
  uint8_t now[6];
  esp_wifi_get_mac(WIFI_IF_STA, now);
  Serial.printf("# mac %02X:%02X:%02X:%02X:%02X:%02X\n", now[0], now[1],
                now[2], now[3], now[4], now[5]);
}

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  startRadio(nullptr);
}

void loop() {
  if (got) {
    Serial.printf("heard %02X:%02X:%02X:%02X:%02X:%02X %s\n", heardFrom[0],
                  heardFrom[1], heardFrom[2], heardFrom[3], heardFrom[4],
                  heardFrom[5], heardText);
    got = false;
  }
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n');
  line.trim();
  if (line.startsWith("mac ")) {
    uint8_t mac[6];
    if (parseMac(line.c_str() + 4, mac)) startRadio(mac);
  } else if (line.startsWith("send ") || line.startsWith("sendhex ")) {
    bool hex = line.startsWith("sendhex ");
    int from = hex ? 8 : 5;
    int space = line.indexOf(' ', from);
    String to = line.substring(from, space);
    String text = line.substring(space + 1);
    if (hex) {
      String bytes;
      for (unsigned i = 0; i + 1 < text.length(); i += 2) {
        bytes += (char)strtol(text.substring(i, i + 2).c_str(), nullptr, 16);
      }
      text = bytes;
    }
    uint8_t mac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
    if (to != "*" && !parseMac(to.c_str(), mac)) return;
    if (!esp_now_is_peer_exist(mac)) {
      esp_now_peer_info_t peer = {};
      memcpy(peer.peer_addr, mac, 6);
      peer.channel = 1;
      esp_now_add_peer(&peer);
    }
    esp_err_t e = esp_now_send(mac, (const uint8_t *)text.c_str(),
                               text.length());
    Serial.printf("# sent %d bytes: %s\n", text.length(),
                  e == ESP_OK ? "ok" : "refused");
  }
}
