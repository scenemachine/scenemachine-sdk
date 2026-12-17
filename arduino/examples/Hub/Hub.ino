/**
 * Hub: the Scene Machine hub firmware.
 *
 * Flash this onto any ESP32 board, plug it into a computer's USB, and a web
 * page using the Scene Machine SDK can reach every device in the room
 * through it (docs/HUB.md). It isn't a cut-down example: this is the real
 * hub firmware, the same on every hub, built once per chip family.
 *
 * Build settings (Tools menu in the Arduino IDE, or arduino/tests/build.sh):
 * - ESP32-S3 (XIAO S3): USB Mode "USB-OTG (TinyUSB)" and USB CDC On Boot
 *   "Disabled", so the hub starts USB itself and can show the name the
 *   page gives it (docs/HUB.md, "The hub's identity"). Flashing it again
 *   then needs BOOT held while plugging in. "Hardware CDC and JTAG" works
 *   too, under the chip's own name.
 * - ESP32-C3: USB CDC On Boot "Enabled"
 * - ESP32-C6 (XIAO C6), original ESP32: the defaults
 *
 * Then type `hub status` in the Serial Monitor (115200, newline) to see
 * the hub's report.
 */

#include <SceneMachine.h>

SceneMachineHub hub;


void setup() {
  // On a XIAO ESP32-C6 with an antenna in its socket: hub.begin(true);
  hub.begin();
}


void loop() {
  hub.loop();
}
