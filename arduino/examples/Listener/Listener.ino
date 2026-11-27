/**
 * Listener: a test tool that prints everything it hears on the radio.
 *
 * Flash it onto a second board, open its Serial Monitor (115200, newline),
 * and every ESP-NOW packet in range shows up as a JSON line, with when it
 * arrived in microseconds, so you can see the hub's repeats and their
 * spacing. arduino/tests/hub_test.py uses it to check the hub.
 *
 * It also plays a device in one small way: a line asking for an ack
 * (`seq=5&...&ack=1`) gets the answer a real device would send back,
 * `ack=5&name=listener`, to whoever sent it.
 *
 * Type these in its Serial Monitor:
 * - `status`: its MAC, and how many packets it dropped
 * - `send <MAC or *> <line>`: sends a line, as a device would
 */

#include <SceneMachine.h>

SceneMachineRadio radio;

char typed[300];
size_t typedLen = 0;
char out[SM_MAX_PACKET * 6 + 100];


/**
 * Finds a key's value in a key=value line, or returns false.
 */
bool findValue(const char *line, size_t len, const char *key,
               const char *&value, size_t &valueLen) {
  size_t keyLen = strlen(key);
  for (size_t i = 0; i + keyLen < len; i++) {
    bool atStart = i == 0 || line[i - 1] == '&';
    if (!atStart || strncmp(line + i, key, keyLen) || line[i + keyLen] != '=') {
      continue;
    }
    value = line + i + keyLen + 1;
    valueLen = 0;
    while (value + valueLen < line + len && value[valueLen] != '&') valueLen++;
    return true;
  }
  return false;
}


/**
 * Sends one line and waits for the radio to say how it went.
 */
bool sendLine(const uint8_t *to, const char *line, size_t len) {
  if (!radio.send(to, (const uint8_t *)line, len)) return false;
  uint32_t start = millis();
  bool ok = false;
  while (millis() - start < 200) {
    if (radio.sendDone(ok)) return ok;
  }
  return false;
}


/**
 * Prints a heard packet, and answers it if it asks for an ack.
 */
void heard(const SceneMachinePacket &packet) {
  char from[18];
  SceneMachineRadio::formatMac(packet.from, from);
  int n = snprintf(out, sizeof(out),
                   "{\"ev\":\"heard\",\"from\":\"%s\",\"rssi\":%d,"
                   "\"at\":%lu,\"line\":\"", from, packet.rssi,
                   (unsigned long)packet.at);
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
  out[n++] = '\n';
  Serial.write((const uint8_t *)out, n);

  const char *line = (const char *)packet.data;
  const char *ack, *seq;
  size_t ackLen, seqLen;
  if (findValue(line, packet.len, "ack", ack, ackLen) && ackLen == 1 &&
      ack[0] == '1' && findValue(line, packet.len, "seq", seq, seqLen)) {
    char reply[64];
    int r = snprintf(reply, sizeof(reply), "ack=%.*s&name=listener",
                     (int)seqLen, seq);
    sendLine(packet.from, reply, r);
  }
}


/**
 * Acts on a line typed into the Serial Monitor.
 */
void command(const char *line, size_t len) {
  if (len == 6 && strncmp(line, "status", 6) == 0) {
    uint8_t mac[6];
    char macText[18];
    radio.mac(mac);
    SceneMachineRadio::formatMac(mac, macText);
    Serial.printf("{\"ev\":\"listener\",\"mac\":\"%s\",\"dropped\":%lu}\n",
                  macText, (unsigned long)radio.dropped());
  } else if (len > 7 && strncmp(line, "send ", 5) == 0) {
    const char *address = line + 5;
    const char *space =
        (const char *)memchr(address, ' ', line + len - address);
    if (!space) {
      Serial.println("{\"ev\":\"error\",\"error\":\"send <MAC or *> <line>\"}");
      return;
    }
    uint8_t mac[6];
    bool broadcast = space - address == 1 && address[0] == '*';
    if (!broadcast &&
        !SceneMachineRadio::parseMac(address, space - address, mac)) {
      Serial.println("{\"ev\":\"error\",\"error\":\"bad address\"}");
      return;
    }
    bool ok = sendLine(broadcast ? nullptr : mac, space + 1,
                       line + len - space - 1);
    Serial.printf("{\"ev\":\"sent\",\"ok\":%s}\n", ok ? "true" : "false");
  } else if (len > 0) {
    Serial.println("{\"ev\":\"error\",\"error\":\"unknown command\"}");
  }
}


void setup() {
  Serial.begin(115200);
  if (!radio.begin(SM_HUB_CHANNEL)) {
    Serial.println("{\"ev\":\"error\",\"error\":\"no radio\"}");
  }
}


void loop() {
  sceneMachineNudgeUsb();   // so no line sticks on its way out
  SceneMachinePacket packet;
  while (radio.receive(packet)) heard(packet);
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      command(typed, typedLen);
      typedLen = 0;
    } else if (typedLen < sizeof(typed)) {
      typed[typedLen++] = c;
    }
  }
}
