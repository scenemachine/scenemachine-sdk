# The Arduino SDK

> **Partly built.** Here now: the radio layer, the hub firmware, the message parser, and the device layer: states, filters, `seq`, acks, reports and events ([Building a device](#building-a-device)). Still design, as far as we understand it today: pairing, `who`, the effects and colors, and firmware updates. See the [roadmap](../ROADMAP.md).

The Arduino library for building Scene Machine devices and the hub on ESP32 boards, and the reference for anyone building a device another way. Anything that can read a line of text and do the right thing can be a device ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 4).

## What a device does

- **Parse one message**, `key=value` parts of up to 195 characters in all, ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md)), small enough for an AVR Nano, with the same readable keys as JavaScript (`effect`, `colors`, `starts`, ...).
- **Read lists** with one routine, by walking a value's commas in place with no memory set aside. The same routine reads the tags in `toTags=` and in a pair message, and color and position lists in values. A single value is a one-item list.
- **Match the filter keys** `toName`, `toType` and `toTags` (all of them) against what it stored at pairing. Ignore the message if any present key doesn't match. No filter keys means every device.
- **Apply a `seq` only if it's newer** than the last applied. Store the last applied per hub, and start fresh when paired. Keep it in a 64-bit number (`uint64_t`): a `seq` can go up to 999,999,999,999, so 32 bits would overflow in 2039.
- **Replace its state** with the message's values, defaults for the rest. Run `fade` locally, so transitions are smooth.
- **Turn colors into its own LEDs:** a color (`ff8800`) or a white (`2700k`), scaled by `brightness`, mapped to however it's built: RGB, RGBW with a known white temperature, or warm and cool whites. Helpers in the library do the math (`rgbToRgbw()`, `kelvinToRgb()`); the device's LED layout is a setting in its sketch ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md#color-and-white)).
- **Read positions** given as `50%` against its own LED count (`floor(percent × numLeds / 100)`, ranges half-open), and plain numbers as pixel indexes.
- **Answer `ack=1`** with `ack=<seq>&name=<name>`.
- **Shrug off lines it doesn't understand** on its USB serial port, `hub status` in particular: the SDK sends it to every board it may use, to find the hub ([HUB.md](../docs/HUB.md#the-usb-link)). A device may answer with an error line, or say nothing; it must not act on it.
- **Send events** (`evt=solved&es=<n>`) when something happens, and resend each until the hub answers `got=<n>`: every 250 ms for 2 s, then every 2 s, keeping up to 8 in order ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md#messages-from-devices)).
- **Send reports** (`rep=1&...`, all current values) whenever one changes, and again with each status.
- **Answer `who`** with its id, kind, board, firmware, and whether it's paired (and to whom).
- **Store its name, type, tags and hub id** from a pair message, in flash so they survive a power cut, and obey only that hub ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 12). They're what the device matches `toName`, `toType` and `toTags` against, so a device that hasn't been paired, or was reset, acts only on lines with no filter. It reports them in its `who` answer and status, so the SDK can resend them if they've drifted from the room's saved list.
- **Take firmware** in acked chunks, check the signature, switch, and fall back if the new image doesn't check in.
- **Report on itself:** firmware version, signal, missed sequence numbers, uptime, reset reason.

## Radio settings

What worked in our tests ([ARCHITECTURE.md, "What we measured"](../docs/ARCHITECTURE.md#what-we-measured)):

- ESP-NOW broadcast, unencrypted, on a fixed channel (picked by the hub at setup).
- TX power 20 dBm, Wi-Fi power save off.
- The hub sends at 1 Mbps (802.11b) for range; devices use the default rate.
- Received packets go into a locked ring buffer from the radio callback, never a single slot.
- On a XIAO ESP32-C6, the antenna is picked in firmware: GPIO3 LOW powers the RF switch, then GPIO14 selects the on-board or external antenna.

## Boards

- **Devices:** Seeed XIAO ESP32-C6 (on-board antenna) or XIAO ESP32-S3 (flex antenna). The ESP32-C3 SuperMini works but has the least margin and runs hot under heavy sending.
- **Hub:** any ESP32; a XIAO ESP32-S3 with an external antenna, upright, is recommended ([HUB.md, "Hub boards"](../docs/HUB.md#hub-boards)). The hub sketch builds per chip family and leaves out what a chip can't do (its own USB name and WebUSB need an S2 or S3).
- **Wired-only devices:** anything with a UART, an AVR Nano included. The message parser is written for them already (plain C++, no heap); the device layer needs an ESP32 for now.

## The library

An ordinary Arduino library. This folder, `arduino/`, is the library itself:

```
arduino/
  README.md                this guide
  library.properties       its name, version and supported boards
  src/
    SceneMachine.h         include this one
    SceneMachineRadio.*    ESP-NOW, set up the way our tests found best
    SceneMachineHub.*      the hub: the USB protocol and the radio pipe
    SceneMachineUsb.*      which kind of USB the board has, and a USB fix
    SceneMachineMessage.*  reads one message
    SceneMachineDevice.*   a device: states, filters, acks, reports, events
  examples/
    HelloDevice/           the smallest device: its own LED and BOOT button
    Hub/                   the hub firmware (docs/HUB.md)
    Listener/              a test tool: prints everything it hears on the radio
  tests/
    build.sh               compiles every sketch for every hub family
    hub_test.py            checks a real hub, with a Listener board beside it
    message_test.py        checks the message parser against the shared vectors
    message_dump.cpp       the parser, built on a computer for message_test.py
    EventTest/             a test tool: sends an event every 3 seconds
```

Planned beside them: the effects, a `Candle` example, and `RadioModule`, the radio-to-serial bridge for other controllers (ARCHITECTURE.md, decision 14).

**To install it,** copy this `arduino/` folder into your Arduino `libraries` folder and rename it `SceneMachine`, or zip it and use Sketch → Include Library → Add .ZIP Library. The examples then show up under File → Examples → SceneMachine. (The Library Manager wants a library at the root of its own repository, so listing it there will need a small mirror repository; see the [roadmap](../ROADMAP.md).)

**Examples stay small.** A real prop has more to it than an example should: battery care, charging, its exact pins. That firmware lives in its own project and builds on this library. The exception is the **Hub**: its example is the real hub firmware, the same on every hub, so the SDK can rely on what a hub does.

### Building a device

A device is one `SceneMachineDevice`, called `me`, because it's the board itself, as the room sees it. [HelloDevice](examples/HelloDevice/HelloDevice.ino) is the whole idea in a page:

```cpp
#include <SceneMachine.h>

SceneMachineDevice me;

void setup() {
  me.setName("my-hello-device");  // what the page calls it
  me.setType("led");
  me.begin();                     // start listening, and print the MAC
}

void loop() {
  // A new state arrived from the page.
  if (me.newState()) {
    bool lit = me["lit"];
    // ... light the LED, or not
  }

  // Tell the page whether BOOT is held down.
  bool pressed = digitalRead(0) == LOW;
  me.report("pressed", pressed);
}
```

| Call | What it does |
|---|---|
| `me.setName("hello")`, `me.setType("led")`, `me.setTags("odd,over")` | Who this device is, for the page's filters. Letters, digits, `.`, `_` and `-`; matched exactly, capitals and all. Until pairing ([roadmap](../ROADMAP.md), milestone 7), these are the device's name, type and tags. |
| `me.begin()` | Starts the radio and the USB serial port (115200 baud), and prints the name and MAC. |
| `me.newState()` | Does the device's work: reads the radio and Serial, checks each message's filter and `seq`, acks, resends events, sends reports. Call it every loop. True once per new state. |
| `me["lit"]` | A value of the current state. It turns into whatever it's assigned to: `bool` (1 is true; 0, a word or missing is false), whole numbers, `float`, or `const char *` (missing is `""`). `.exists()`, `.is("flame")`, `.count()` and `.item(i)` for lists, and `.toColor(rgb)` for `rrggbb`, are in [SceneMachineMessage.h](src/SceneMachineMessage.h). |
| `me.report("pressed", pressed)` | How something is now: a `bool`, a number, or a word. Call it as often as you like; a message (`rep=1&pressed=1`, with every reported key) goes out only when a value changes, at most every 20 ms, and again every 5 seconds. Up to 8 keys. |
| `me.sendEvent("solved")` | Something happened, once. Resent every 250 ms for 2 seconds, then every 2 seconds, until the page answers `got=`; up to 8 wait at a time, and past that the oldest is dropped. |

**A new state replaces the old one.** `me["lit"]` reads the newest state meant for this device, so a state that doesn't mention `lit` means off, just as it would for any key's default ([VOCAB.md, "State"](../docs/VOCAB.md)). The page resends its latest states about once a second, so a device that restarts is back the way the page wants it within a second or two; `newState()` says true only for a `seq` it hasn't seen.

**Serial works too.** The device takes messages typed into the Serial Monitor, one per line, exactly as it takes the radio's (`seq=1&lit=1`), which is handy for trying a sketch with no hub at all. Each message it sends goes out on Serial as a line of its own; notes for people start with `#`, a character no message can contain, so a program reading the lines can skip them. Lines that aren't messages for it, like the SDK's `hub status`, are ignored.

#### Boards for HelloDevice

Almost every ESP32 board has a BOOT button and an LED of its own, but which pins they're on, and what kind of LED, differs. Set the two pins at the top of the sketch:

| Board | LED | BOOT | Tested |
|---|---|---|---|
| ESP32 boards with an RGB LED on GPIO 2 (like Lonely Binary's) | 2, RGB | 0 | yes |
| ESP32 DevKit V1 and look-alikes | 2, plain, lit when HIGH | 0 | not yet |
| ESP32-S3 DevKitC-1 | 48 (v1.0) or 38 (v1.1), RGB | 0 | not yet |
| ESP32-C3 or C6 DevKit | 8, RGB | 9 | not yet |
| ESP32-C3 SuperMini | 8, plain, lit when LOW | 9 | not yet |
| XIAO ESP32-S3 | 21, plain, lit when LOW | 0 | not yet |
| XIAO ESP32-C6 | 15, plain, lit when LOW | 9 | not yet |

An **RGB LED** (one tiny chip, often a WS2812) takes `rgbLedWrite(pin, red, green, blue)`, as the sketch does. A **plain LED** takes `pinMode(pin, OUTPUT)` in `setup()` and `digitalWrite(pin, HIGH)` or `LOW`; on the boards marked "lit when LOW", LOW is on. Some boards (Espressif's original DevKitC, the XIAO ESP32-C3) have no LED of their own: wire one to any pin, through a resistor.

Then open [`examples/02-hello-device/`](../examples/02-hello-device/) with a hub plugged in, and type in the MAC the board printed.

### Building the hub

In the Arduino IDE, open File → Examples → SceneMachine → Hub, pick your board, and check its USB settings:

| Board | Settings |
|---|---|
| ESP32-S3 (XIAO S3) | USB Mode: Hardware CDC and JTAG |
| ESP32-S3 DevKitC ("ESP32S3 Dev Module"), on its port marked USB | USB CDC On Boot: Enabled |
| ESP32-C3 | USB CDC On Boot: Enabled |
| ESP32-C6 (XIAO C6), the original ESP32 | the defaults |

Then open the Serial Monitor (115200 baud, newline) and type `hub status`.

**Boards with two USB ports** (like the S3 DevKitC) have one on the chip's own USB and one through a USB-to-serial chip. The settings above make a hub that talks on the chip's own port. To use the other port, build with USB CDC On Boot: Disabled instead; the hub then reports `usb: bridge` (not yet tested). Plug into the port the build is for.

**If the hub doesn't answer at all,** the board may be sitting in its built-in loader, which happens when BOOT is held as it starts. Press RST (or EN) once, without BOOT.

### Testing

Check the message parser against the shared vectors, on this computer, with no board (needs Python 3 and a C++ compiler, such as Xcode's or g++):

```
python3 arduino/tests/message_test.py
```

It builds `SceneMachineMessage.cpp` with the computer's own compiler and checks every case in [`docs/test-vectors/messages.json`](../docs/test-vectors/README.md): the same values or the same error for each message, every encoded message reading back as its input, and numbers written exactly as the JavaScript writes them.

Compile every sketch, examples and test tools, for every hub family (needs `arduino-cli` and the esp32 core):

```
sh arduino/tests/build.sh
```

Then flash Hub onto one board and Listener onto another, both on this computer's USB, and run the checks (needs Python 3 and `pip install pyserial`):

```
python3 arduino/tests/hub_test.py --hub /dev/cu.usbmodem1 --listener /dev/cu.usbmodem2
```

It checks the report, the 5 copies of each broadcast and their spacing, a burst taking turns, a full queue, unicasts that are and aren't acked, a device's message coming up untouched, every kind of bad request, and that reopening the port doesn't restart the hub. Add `--replug` to also check a hub on its own power through a USB replug. Every hub family in [the test set](../docs/HUB.md#tested-on-every-release) passes it before a release.

For a device, flash HelloDevice and try everything on [`examples/02-hello-device/`](../examples/02-hello-device/). For events, flash [EventTest](tests/EventTest/EventTest.ino) instead: the same page logs a `tick` every 3 seconds. Unplug the hub for a few seconds, and the ticks sent meanwhile arrive once it's back, each one once.

## Open questions

- The exact keys of `who`, pairing, unpairing and firmware-chunk messages (settled with pairing and updates).
- Which effects ship in the first version, and their keys ([EFFECTS.md](../docs/EFFECTS.md)).
- **A device's sends wait for the radio,** up to 50 ms each, so a sketch's loop stalls a moment while it sends. Fine for HelloDevice; an animation (the candle) may want them queued instead.
- **States from a second page:** a device keeps the last `seq` it applied, from whichever page sent it. A page whose clock is behind sends lower numbers, and is ignored until the device restarts. Pairing stores `seq` per hub, which may be enough.
- The hub firmware's version scheme, and how a hub reports that it's out of date.
