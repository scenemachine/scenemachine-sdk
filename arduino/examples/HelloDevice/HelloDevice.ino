/*
 * HelloDevice: the smallest Scene Machine device.
 *
 * A web page turns this board's own LED on and off, and the page shows
 * whether the board's BOOT button is held down, live. No wiring: just a
 * board and a USB cable. Flash it, then open examples/02-hello-device/
 * with a hub plugged in.
 *
 * A few words:
 * - State: what the page wants this device to be right now, like
 *   { lit: true }. Each new state replaces the last one, so a state
 *   without "lit" means off.
 * - Report: this device telling the page how things are now, like
 *   { pressed: true }. The library sends it when it changes, and again
 *   now and then, so the page catches up even if one goes missing.
 */

#include <SceneMachine.h>

// Your board's LED and BOOT button. These suit an ESP32 board with an
// RGB LED on GPIO 2. For other boards, see the table in arduino/README.md.
const int LED_PIN = 2;
const int BUTTON_PIN = 0;      // BOOT; it reads LOW while pressed

SceneMachineDevice me;         // this board, as the room sees it


void setup() {
  pinMode(BUTTON_PIN, INPUT_PULLUP);

  me.setName("my-hello-device");  // what the page calls it
  me.setType("led");
  me.begin();                  // start listening, and print this board's MAC
}


void loop() {
  // A new state arrived from the page.
  if (me.newState()) {
    bool lit = me["lit"];
    if (lit) {
      rgbLedWrite(LED_PIN, 255, 255, 255);   // white
    } else {
      rgbLedWrite(LED_PIN, 0, 0, 0);         // off
    }
    // A board with a plain LED: add pinMode(LED_PIN, OUTPUT) to setup(),
    // and use digitalWrite(LED_PIN, HIGH) and LOW here instead.
  }

  // Tell the page whether BOOT is held down.
  // A message goes out only when it changes.
  bool pressed = digitalRead(BUTTON_PIN) == LOW;
  me.report("pressed", pressed);
}
