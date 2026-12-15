/*
 * HelloLeds: a strip of LEDs that shows the room's effects.
 *
 * A web page sends a state like { effect: 'flame' }, and this board animates
 * it on its pixels, by itself: a flickering flame, scrolling stripes,
 * lightning, sparkles, fading from one to the next. Flash it, then open
 * examples/03-hello-leds/ with a hub plugged in.
 *
 * Wiring: a WS2812 strip (NeoPixels) with its data wire on LED_PIN, its
 * 5V and GND to the board's. Three pixels make a candle; a longer strip
 * works the same.
 *
 * Its name, tags, length and the rest can be set from the room setup page
 * (examples/04-room-setup/), with no rebuild: the values below are only
 * where it starts. Until the page names it, it goes by its nickname, made
 * from its MAC, like cheerful-coral-ghost.
 *
 * A few words:
 * - Effect: what the LEDs show, like flame, with its colors and speed
 *   (docs/EFFECTS.md has them all).
 * - Fade: how long a new state takes to blend in over the last one, as
 *   { effect: 'solid', color: '#000000', fade: 2000 } for a slow fade to
 *   black.
 */

#include <SceneMachine.h>

// Your strip. These suit an ESP32-C3 SuperMini with three pixels on GPIO 4.
const int LED_PIN = 4;
const int PIXELS = 3;

// This sketch's name and version. With a name, the setup page can update
// it over the radio, with images built from this sketch (SceneMachineUpdate.h).
const char* FIRMWARE = "0.4.0";

SceneMachineDevice me;         // this board, as the room sees it
SceneMachineLeds leds;         // its strip


void setup() {
  me.setType("led");           // what it is: the page reaches every "led"
  me.setFirmware("hello-leds", FIRMWARE);
  leds.setPin(LED_PIN);
  leds.setPixels(PIXELS);
  leds.setLayout("grb");       // most strips; if red shows as green, "rgb"
  // A long strip on its own supply: the most it may draw, in milliamps,
  // with some headroom (12000 for a 15 A supply).
  // leds.setPowerLimit(12000);
  leds.begin(me);              // the page can change all of these
  me.begin();                  // start listening, and print this board's MAC
}


void loop() {
  // A new state arrived from the page: start showing it.
  if (me.newState()) {
    leds.setState(me);
  }

  // Draw the next frame, when one is due.
  leds.draw();
}
