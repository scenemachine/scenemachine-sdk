/**
 * Leds: our firmware for a strip of LEDs, the one we publish.
 *
 * Like Hub, this isn't a cut-down example: it's the real firmware for an
 * LED strip, a candle or a ceiling run, built for each chip and published
 * with every release (arduino/tools/release.py), so a board can be flashed
 * from a web page with no Arduino IDE, and updated over the radio after.
 * To learn how a strip works, start with HelloLeds, which this grew from.
 *
 * Wiring: a WS2812 strip (NeoPixels) with its data wire on GPIO 4 (the
 * default: the room setup page can move it to another pin), and its
 * 5V and GND to the board's (or to its own supply, for a long strip, with
 * the grounds joined).
 *
 * Why so few pixels, and a power limit, by default? Because it doesn't
 * know what it's wired to. Three pixels and 1000 mA are safe on any USB
 * port; the room setup page then sets the strip's real length, and raises
 * the limit for a strip on its own supply, with no rebuild
 * (SceneMachineLeds.h has the settings).
 *
 * Build settings (Tools menu in the Arduino IDE, or release.py):
 * - ESP32-C3: USB CDC On Boot "Enabled"
 * - ESP32-S3: USB Mode "Hardware CDC and JTAG", USB CDC On Boot "Enabled"
 */

#include <SceneMachine.h>

// Where the strip starts: what the page can change, it changes.
const int LED_PIN = 4;
const int PIXELS = 3;
const long POWER_LIMIT = 1000;   // milliamps; 0 for no limit

// What it shows from power-up until the room sends a look: a dim warm
// glow, so a strip just wired up shows it works with no hub, and a room's
// lights come back on, low, after a power cut.
const char* START_LOOK = "effect=solid&color=ff9040&brightness=40";

// The firmware's name and version: updates take only images named "leds",
// for this chip.
const char* FIRMWARE = "0.4.3";

SceneMachineDevice me;         // this board, as the room sees it
SceneMachineLeds leds;         // its strip


void setup() {
  me.setType("led");           // what it is: the page reaches every "led"
  me.setFirmware("leds", FIRMWARE);
  leds.setPin(LED_PIN);
  leds.setPixels(PIXELS);
  leds.setLayout("grb");       // most strips; the page can change it
  leds.setPowerLimit(POWER_LIMIT);
  leds.begin(me);              // the page can change all of these
  me.begin();                  // start listening, and print this board's MAC

  SceneMachineMessage look;    // glow until the room says otherwise
  look.read(START_LOOK, strlen(START_LOOK));
  leds.setState(look);
}


void loop() {
  // A new state arrived from the page: start showing it.
  if (me.newState()) {
    leds.setState(me);
  }

  // Draw the next frame, when one is due.
  leds.draw();
}
