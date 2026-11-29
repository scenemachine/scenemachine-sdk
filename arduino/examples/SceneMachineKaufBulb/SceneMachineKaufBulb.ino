/*
 * SceneMachineKaufBulb: firmware for a KAUF smart bulb (an A15 or A19
 * RGBWW bulb), so it joins a Scene Machine room like any of our devices:
 * found and paired from the room setup page, signed, and running the
 * room's effects, over the radio, with no Wi-Fi.
 *
 * It's flashed once, over Wi-Fi, from the bulb's own web page: see
 * FLASHING.md beside this sketch. README.md says what it does and why.
 *
 * A few words:
 * - Rescue mode: switched off and on 5 times quickly, the bulb forgets its
 *   room, as every device does, and also opens its own Wi-Fi for 10
 *   minutes, with an upload page, so new firmware can always be put on it,
 *   even if a bug kept it off the radio. The bulb has no USB port, so this
 *   is its only way in. While it's open, the bulb throbs a bright lime,
 *   like nothing else it shows, and ignores the room.
 * - Power limits: KAUF's own firmware holds each channel to 80%, and this
 *   one does too, with all the channels together held to one channel's
 *   full. A bulb with every LED at full can burn out.
 */

#include <SceneMachine.h>
#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <ESP8266HTTPUpdateServer.h>

// KAUF's pins and white LEDs (their ESPHome config, kauf-bulb.yaml).
const int RED_PIN = 4;
const int GREEN_PIN = 12;
const int BLUE_PIN = 14;
const int COOL_PIN = 5;
const int WARM_PIN = 13;
const uint16_t COOL_KELVIN = 6600;
const uint16_t WARM_KELVIN = 2800;

// KAUF's own limit on each channel, and their PWM frequency.
const float CHANNEL_LIMIT = 0.8;
const uint16_t PWM_HZ = 250;

// This firmware's version: in its answer to `who`, and on the setup page.
const char FIRMWARE[] = "0.2.1";

// How long rescue mode lasts, and what the bulb shows meanwhile.
const uint32_t RESCUE_MS = 10UL * 60 * 1000;
const char RESCUE_LOOK[] = "effect=throb&color=80ff00&speed=0.5";

SceneMachineDevice me;         // this bulb, as the room sees it
SceneMachineLight light;       // its LEDs

// Rescue mode's page: the bulb's name and firmware, and an upload form.
const char RESCUE_PAGE[] PROGMEM =
    "<!doctype html><meta name=viewport content='width=device-width'>"
    "<title>Scene Machine bulb</title>"
    "<h2>Scene Machine bulb: rescue mode</h2>"
    "<p>Choose a firmware image (.bin or .bin.gz), then Upload. The bulb "
    "restarts when it's done.</p>"
    "<form method=POST action=/update enctype=multipart/form-data>"
    "<input type=file name=firmware accept='.bin,.gz'> "
    "<input type=submit value=Upload></form>";

ESP8266WebServer rescueServer(80);
ESP8266HTTPUpdateServer rescueUpdater;
bool rescuing = false;
uint32_t rescueStartedAt = 0;


/**
 * Rescue mode: the bulb's own Wi-Fi, "SceneMachine-<nickname>", open, at
 * http://192.168.4.1/, for RESCUE_MS. Then it restarts, back to the
 * radio alone.
 */
void startRescue() {
  char name[48];
  snprintf(name, sizeof(name), "SceneMachine-%s", me.nickname());
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(name, nullptr, SM_HUB_CHANNEL);
  rescueUpdater.setup(&rescueServer, "/update");
  // Our own page, with a file chooser that takes .bin.gz files: the stock
  // one's lists only .bin, and some computers grey out .gz in it.
  rescueServer.on("/", []() {
    rescueServer.send_P(200, "text/html", RESCUE_PAGE);
  });
  rescueServer.begin();
  SceneMachineMessage look;
  look.read(RESCUE_LOOK, strlen(RESCUE_LOOK));
  light.setState(look);
  rescuing = true;
  rescueStartedAt = millis();
  Serial.printf("# Rescue mode: join %s, open http://192.168.4.1/\n",
                name);
}


void setup() {
  me.setType("bulb");
  me.setFirmware(FIRMWARE);
  light.setPins(RED_PIN, GREEN_PIN, BLUE_PIN, COOL_PIN, WARM_PIN);
  light.setWhites(COOL_KELVIN, WARM_KELVIN);
  light.setChannelLimit(CHANNEL_LIMIT);
  light.setFrequency(PWM_HZ);
  light.begin(me);             // glows a low red until told otherwise
  me.begin();
  if (me.justReset()) startRescue();
}


void loop() {
  // In rescue mode, the room waits: the bulb shows it's being rescued.
  if (me.newState() && !rescuing) {
    light.setState(me);
  }
  light.draw();

  if (rescuing) {
    rescueServer.handleClient();
    if (millis() - rescueStartedAt > RESCUE_MS) ESP.restart();
  }
}
