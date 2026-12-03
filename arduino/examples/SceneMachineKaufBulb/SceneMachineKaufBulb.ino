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
 *   room, as every device does, and also opens its own Wi-Fi, with an
 *   upload page (RescuePages.h), until it's switched off, so new firmware
 *   can always be put on it, even if a bug kept it off the radio. The bulb
 *   has no USB port, so this is its only way in. While it's open, the bulb
 *   throbs green and ignores the room. The quick switch-ons before it show
 *   a traffic light, so it's plain each one counted: red, orange, yellow.
 *   Off has to last until the bulb has really gone out, and on under 10
 *   seconds.
 * - Power limits: KAUF's own firmware holds each channel to 80%, and this
 *   one does too, with all the channels together held to one channel's
 *   full. A bulb with every LED at full can burn out.
 */

#include <SceneMachine.h>
#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <Updater.h>

#include "RescuePages.h"

// Where the sketch's EEPROM area starts (the linker says): KAUF's firmware
// kept its settings there.
extern "C" uint32_t _EEPROM_start;

// KAUF's pins and white LEDs (their ESPHome config, kauf-bulb.yaml).
const int RED_PIN = 4;
const int GREEN_PIN = 12;
const int BLUE_PIN = 14;
const int COOL_PIN = 5;
const int WARM_PIN = 13;
const uint16_t COOL_KELVIN = 6600;
const uint16_t WARM_KELVIN = 2800;

// KAUF's own limits: each channel at most 80%, and blue at 60% of that
// ("blue really overpowers red and green"), and their PWM frequency.
const float CHANNEL_LIMIT = 0.8;
const float BLUE_SCALE = 0.6;
const uint16_t PWM_HZ = 250;

// This firmware's version: in its answer to `who`, on the setup page, and
// checked by updates over the radio (an older one isn't taken).
const char* FIRMWARE = "0.3.0";

// What the bulb shows in rescue mode: a green throb.
const char* RESCUE_LOOK = "effect=throb&color=00ff00&speed=0.5";

SceneMachineDevice me;         // this bulb, as the room sees it
SceneMachineLight light;       // its LEDs

ESP8266WebServer rescueServer(80);
bool rescuing = false;
bool uploadFailed = false;


/**
 * Sends a page: the top, one of the RescuePages.h bodies, the help below
 * it (but not below done: the bulb is restarting), with the blanks filled
 * in, and the bottom. `why` is a failed upload's reason, shown small.
 */
void sendPage(const char *body, const String &why = "") {
  String page = FPSTR(RESCUE_TOP);
  page += FPSTR(body);
  if (body != RESCUE_DONE) {
    String help = FPSTR(RESCUE_HELP);
    help.replace("%NAME%", me.nickname());
    help.replace("%FIRMWARE%", FIRMWARE);
    help.replace("%WHY%", why.length() ? " &middot; " + why : "");
    page += help;
  }
  page += FPSTR(RESCUE_BOTTOM);
  rescueServer.send(200, "text/html", page);
}


/**
 * Takes an uploaded firmware image, a piece at a time, into the flash
 * beside the running one. The ESP8266 takes .bin.gz images as they are,
 * and unpacks them when it restarts.
 */
void takeUpload() {
  HTTPUpload &upload = rescueServer.upload();
  if (upload.status == UPLOAD_FILE_START) {
    uploadFailed = false;
    uint32_t room = (ESP.getFreeSketchSpace() - 0x1000) & 0xFFFFF000;
    if (!Update.begin(room)) uploadFailed = true;
  } else if (upload.status == UPLOAD_FILE_WRITE && !uploadFailed) {
    if (Update.write(upload.buf, upload.currentSize) != upload.currentSize) {
      uploadFailed = true;
    }
  } else if (upload.status == UPLOAD_FILE_END && !uploadFailed) {
    if (!Update.end(true)) uploadFailed = true;
  } else if (upload.status == UPLOAD_FILE_ABORTED) {
    Update.end(false);
    uploadFailed = true;
  }
}


/**
 * The upload is over: the success page and a restart onto the new
 * firmware, or the failed page, and rescue mode carries on.
 */
void uploadDone() {
  if (uploadFailed || Update.hasError()) {
    String why = Update.getErrorString();
    if (why.length() == 0) why = "The upload didn't finish.";
    Serial.printf("# Upload refused: %s\n", why.c_str());
    sendPage(RESCUE_FAILED, why);
    Update.clearError();
    return;
  }
  sendPage(RESCUE_DONE);
  delay(1000);                 // let the page reach the browser
  ESP.restart();
}


/**
 * Rescue mode: the bulb's own Wi-Fi, "SceneMachine-<nickname>", open, and
 * its pages at http://192.168.4.1/, until it's switched off or new firmware
 * goes on. Meanwhile it throbs green and ignores the room.
 */
void startRescue() {
  char name[48];
  snprintf(name, sizeof(name), "SceneMachine-%s", me.nickname());
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(name, nullptr, SM_HUB_CHANNEL);
  rescueServer.on("/", HTTP_GET, []() { sendPage(RESCUE_FORM); });
  rescueServer.on("/update", HTTP_GET, []() { sendPage(RESCUE_FORM); });
  rescueServer.on("/update", HTTP_POST, uploadDone, takeUpload);
  rescueServer.onNotFound([]() { sendPage(RESCUE_FORM); });
  rescueServer.begin();
  SceneMachineMessage look;
  look.read(RESCUE_LOOK, strlen(RESCUE_LOOK));
  light.setState(look);
  rescuing = true;
  Serial.printf("# Rescue mode: join %s, open http://192.168.4.1/\n",
                name);
}


/**
 * Wipes what KAUF's firmware left in flash, once: its settings sector
 * (your Wi-Fi network's name and password, among them, in plain text) and
 * the chip's own Wi-Fi settings. Our firmware uses neither, and a bulb
 * that's passed on shouldn't carry them.
 */
void forgetKaufSettings() {
  SceneMachineStore flash;
  flash.begin("sm-kauf", false);
  if (flash.getUChar("wiped", 0) == 1) return;
  uint32_t sector = ((uint32_t)&_EEPROM_start - 0x40200000) / 4096;
  ESP.flashEraseSector(sector);
  ESP.eraseConfig();
  flash.putUChar("wiped", 1);
  Serial.println("# KAUF's old settings, Wi-Fi included, wiped");
}


void setup() {
  me.setType("bulb");
  me.setFirmware("kauf-bulb", FIRMWARE);   // updates over the radio take
                                           // only kauf-bulb images
  light.setPins(RED_PIN, GREEN_PIN, BLUE_PIN, COOL_PIN, WARM_PIN);
  light.setWhites(COOL_KELVIN, WARM_KELVIN);
  light.setChannelLimit(CHANNEL_LIMIT);
  light.setChannelScale(SM_LIGHT_BLUE, BLUE_SCALE);
  light.setFrequency(PWM_HZ);
  light.begin(me);             // glows a low red until told otherwise
  me.begin();
  forgetKaufSettings();
  if (me.justReset()) startRescue();
}


void loop() {
  // In rescue mode, the room waits: the bulb shows it's being rescued.
  if (me.newState() && !rescuing) {
    light.setState(me);
  }
  light.draw();

  if (rescuing) rescueServer.handleClient();
}
