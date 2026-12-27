# The Arduino SDK

> **Partly built.** Here now: the radio layer, the hub firmware, the message parser, the device layer: states, filters, `seq`, acks, reports and events ([Building a device](#building-a-device)), LED strips with every effect in [EFFECTS.md](../docs/EFFECTS.md#the-list), on RGB strips ([Building an LED device](#building-an-led-device)), pairing and settings ([Pairing and settings](#pairing-and-settings)), lights like KAUF bulbs ([Building a light](#building-a-light)), and firmware updates over the radio ([Firmware updates](#firmware-updates)). Still design, as far as we understand it today: RGBW and other LED strip layouts. See the [roadmap](../ROADMAP.md).

The Arduino library for building Scene Machine devices and the hub on ESP32 boards, and the reference for anyone building a device another way. Anything that can read a line of text and do the right thing can be a device ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 4).

## What a device does

- **Parse one message**, `key=value` parts of up to 195 characters in all, ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md)), small enough for an AVR Nano, with the same readable keys as JavaScript (`effect`, `colors`, `starts`, ...).
- **Read lists** with one routine, by walking a value's commas in place with no memory set aside. The same routine reads the tags in `toTags=` and in its settings, and color and position lists in values. A single value is a one-item list.
- **Match the filter keys** `toName`, `toType` and `toTags` (all of them) against its name, type and tags. Ignore the message if any present key doesn't match. No filter keys means every device.
- **Apply a `seq` only if it's newer** than the last applied. Store the last applied per hub, and start fresh when paired. Keep it in a 64-bit number (`uint64_t`): a `seq` can go up to 999,999,999,999, so 32 bits would overflow in 2039.
- **Replace its state** with the message's values, defaults for the rest. Run `fade` locally, so transitions are smooth.
- **Turn colors into its own LEDs:** a color (`ff8800`) or a white (`2700k`), scaled by `brightness`, mapped to however it's built: RGB, RGBW with a known white temperature, or warm and cool whites. Helpers in the library do the math (`rgbToRgbw()`, `kelvinToRgb()`); the device's LED layout is a setting in its sketch ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md#color-and-white)).
- **Read positions** given as `50%` against its own LED count (`floor(percent × numLeds / 100)`, ranges half-open), or the whole longer strip's if it has a window, and plain numbers as pixel indexes.
- **Answer `ack=1`** with `ack=<seq>&name=<name>`.
- **Shrug off lines it doesn't understand** on its USB serial port, `hub status` in particular: the SDK sends it to every board it may use, to find the hub ([HUB.md](../docs/HUB.md#the-usb-link)). A device may answer with an error line, or say nothing; it must not act on it.
- **Send events** (`evt=solved&es=<n>`) when something happens, and resend each until the hub answers `got=<n>`: every 250 ms for 2 s, then every 2 s, keeping up to 8 in order ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md#messages-from-devices)).
- **Send reports** (`rep=1&...`, all current values) whenever one changes, and again with each status.
- **Answer `who`** with its nickname, board, library version, type, and whether it's paired here, elsewhere (and the room), or not at all, then its settings ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md#setting-devices-up)).
- **Keep its pairing and settings** in flash, so they survive a power cut and a reflash: the hub's MAC and room from a pair message, and the name, tags and other settings the page sets. Once paired, obey only that hub ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 12). The page keeps none of it: it learns the room from the devices' answers.
- **Take firmware** in acked chunks, check the signature, switch, and fall back if the new image doesn't check in.
- **Report on itself:** firmware version, signal, missed sequence numbers, uptime, reset reason.

## Radio settings

What worked in our tests ([ARCHITECTURE.md, "What we measured"](../docs/ARCHITECTURE.md#what-we-measured)):

- ESP-NOW broadcast, unencrypted, on a fixed channel (picked by the hub at setup).
- TX power 20 dBm, Wi-Fi power save off.
- The hub sends at 1 Mbps (802.11b) for range; devices use the default rate.
- Received packets go into a locked ring buffer from the radio callback, never a single slot.
- On a XIAO ESP32-C6, the antenna is picked in firmware: GPIO3 LOW powers the RF switch, then GPIO14 selects the on-board or external antenna; a device sketch asks for the socket with `me.setExternalAntenna(true)` before `me.begin()`.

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
    SceneMachineRadio.*    ESP-NOW, set up the way our tests found best (and
                           SceneMachineRadio8266.cpp, on the ESP8266)
    SceneMachineHub.*      the hub: the USB protocol and the radio pipe
    SceneMachineUsb.*      which kind of USB the board has, and a USB fix
    SceneMachineMessage.*  reads one message
    SceneMachineDevice.*   a device: states, filters, acks, reports, events,
                           pairing and settings
    SceneMachineNames.*    every board's nickname, made from its MAC
    SceneMachineSign.*     signatures, counters and the key exchange
    SceneMachineMath.*     FastLED's 8-bit math: waves, noise, blends
    SceneMachineEffects.*  the list of effects, and the layers that fade between them
    effects/               one file for each effect, and the tools they share
    SceneMachineLeds.*     a strip: the effects on real pixels, sent by the RMT
    SceneMachineLight.*    a light on PWM pins, like a bulb: the effects as one pixel
    SceneMachineStore.*    values kept in flash, on the ESP32 and the ESP8266
    SceneMachineUpdate.*   firmware updates: the checks, and the chip's updater
  examples/
    HelloDevice/           the smallest device: its own LED and BOOT button
    HelloLeds/             a strip showing the room's effects: a candle
    Hub/                   the hub firmware (docs/HUB.md)
    Leds/                  our firmware for LED strips, the one we publish
    Listener/              a test tool: prints everything it hears on the radio
    SceneMachineKaufBulb/  firmware for KAUF smart bulbs (ESP8266), with how to
                           flash them
  tools/
    sign_image.py          signs a firmware image, for updates over the radio
    radio_update.py        updates one device (or the hub) from this computer
    release.py             publishes a release to scenemachine.org: the JS,
                           and our firmware, signed
  tests/
    build.sh               compiles every sketch for every hub family
    hub_test.py            checks a real hub, with a Listener board beside it
    message_test.py        checks the message parser against the shared vectors
    message_dump.cpp       the parser, built on a computer for message_test.py
    effects_test.py        checks the effects against the shared frames
    effects_dump.cpp       the effects, built on a computer for effects_test.py
    names_test.py          checks the nicknames against the shared words
    names_dump.cpp         the nicknames, built on a computer for names_test.py
    light_test.py          checks the light math: limits, colors, whites
    light_check.cpp        the checks, built on a computer for light_test.py
    sign_test.py           checks signing against Python's own HMAC
    sign_dump.cpp          signing, built on a computer for sign_test.py
    host_crypto.cpp        SHA-256 and HMAC, for sign_test.py on a computer
    CryptoTest/            a test tool: signing and the key exchange on a board
    crypto_test.py         checks an ESP32 and an ESP8266 agree, with CryptoTest
    Spoofer/               a test tool: plays the attacker, for security_test.py
    security_test.py       checks signed messages on real boards, under attack
    EventTest/             a test tool: sends an event every 3 seconds
```

Planned beside them: `RadioModule`, the radio-to-serial bridge for other controllers (ARCHITECTURE.md, decision 14).

**It needs the esp32 core 3** (ESP-IDF 5) or newer, and no other libraries: LED strips are sent by the ESP32's own RMT.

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
| `me.setName("hello")`, `me.setType("led")`, `me.setTags("odd,over")` | Who this device is, for the page's filters. Letters, digits, `.`, `_` and `-`; matched exactly, capitals and all. The type is fixed; the name and tags are only defaults, until the page sets its own ([Pairing and settings](#pairing-and-settings)). With no name, a device goes by its nickname. |
| `me.begin()` | Starts the radio and the USB serial port (115200 baud), reads its pairing and settings from flash, and prints its name, nickname and MAC. |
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

### Building an LED device

An LED device runs its effects itself: the page sends `{ effect: 'flame' }` once, and the board flickers on its own, so no flicker ever crosses the radio ([EFFECTS.md](../docs/EFFECTS.md)). [HelloLeds](examples/HelloLeds/HelloLeds.ino) adds a `SceneMachineLeds` to HelloDevice:

```cpp
#include <SceneMachine.h>

SceneMachineDevice me;
SceneMachineLeds leds;

void setup() {
  me.setType("led");
  leds.setPin(4);              // the strip's data wire
  leds.setPixels(3);           // how many pixels it has
  leds.setLayout("grb");       // most strips; if red shows as green, "rgb"
  leds.begin(me);              // the page can change these
  me.begin();
}

void loop() {
  if (me.newState()) {
    leds.setState(me);         // start showing it, fading if it says so
  }
  leds.draw();                 // the next frame, when one is due
}
```

| Call | What it does |
|---|---|
| `leds.setPin(4)`, `leds.setPixels(3)`, `leds.setLayout("grb")` | Where the strip is, how long, and the order it takes its colors in (any order of `r`, `g` and `b`). Set when the sketch runs, so one firmware drives any strip, from a 3-pixel candle to a room. |
| `leds.setReversed(true)` | The strip runs the other way: its last pixel shows what an effect draws first, so a strip installed from the other end scrolls the same way round a room as its neighbors. |
| `leds.setWindow(150, 400)` | This strip is part of a longer one, made of several strips on their own boards: here, pixels 150 on of a 400-pixel run, so a gradient runs once round the room. Each board times its effects from when it heard the state, so after many minutes their clocks may drift a little apart (to watch for). |
| `leds.begin(me)` | Makes the pin, length, color order, power limit, reversed and window settings the page can change ([Pairing and settings](#pairing-and-settings)), with the values above as defaults, and flashes the strip white when the page asks the device to blink. Call it after the setters, before `me.begin()`. |
| `leds.setState(me)` | Starts showing the state: its `effect`, colors and levels, fading in over what's showing for `fade` milliseconds. An unknown effect is ignored, with a note on Serial. A state that looks just like the one showing changes nothing, so the page's repeats don't restart a throb. |
| `leds.setPowerLimit(12000)` | The most current the strip may draw, in milliamps; a frame that would draw more is dimmed evenly until it fits. For long strips: 419 pixels of full white draw 18 to 25 A. Leave headroom (12000 for a 15 A supply). It's an estimate for 5 V WS2812s; no limit unless set. |
| `leds.draw()` | Draws a frame if one is due, at most 30 a second, and otherwise returns at once. Call it every loop. |

**Effects are a function of the time.** Every pixel is worked out from the state and how long it has been showing, and nothing else, so the same moment always looks the same: on a strip, in the [simulator](../js/README.md#simulated-leds), or in a test. A slow frame can't make them drift apart.

**Fades are layers.** A new state fades in over the last, and both keep moving: a flame fading out keeps flickering as it dims. A state arriving mid-fade fades in over the half-done fade, so nothing jumps. Up to 3 layers run at once; a fourth drops the oldest.

**Sending never stalls the loop.** The device's radio packets wait in a small queue, and go out one at a time as the radio finishes each, so a report or event never makes a flame hitch.

Each effect is a file in `src/effects/`, listed in `SceneMachineEffects.cpp`, with the steps for adding one ([EFFECTS.md, "Adding an effect"](../docs/EFFECTS.md#adding-an-effect)). They're built on FastLED's 8-bit math (`SceneMachineMath.cpp`, copied under FastLED's MIT license so a sketch doesn't need FastLED, and checked against FastLED itself on a board). Their JavaScript twins are in [`js/effects/`](../js/effects/).

### Pairing and settings

A board needs no button and no rebuild to join a room. Fresh from flashing, it goes by its nickname, three words made from its MAC (`cheerful-coral-ghost`), and obeys any hub. A room setup page ([`examples/04-room-setup/`](../examples/04-room-setup/)) finds it, makes it blink, claims it for the hub's room, and sets its name, tags and settings. The board keeps them all in flash, with the room key the hub hands it by a key exchange, and from then on obeys only messages from that hub signed with that key ([SECURITY.md](../docs/SECURITY.md#level-2-a-savvy-guest)); it signs what it sends, too. The library does all of it inside `newState()`; the messages are in [MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md#setting-devices-up).

**Leaving a room.** Only a board in no room can be paired. A paired board leaves its room when its hub unpairs it, when `unpair=1` is typed in its Serial Monitor, or when it's switched off and on 5 times quickly, each time on for under 10 seconds: the way out when its hub is dead or lost, which needs someone at its power but no tools.

| Call | What it does |
|---|---|
| `me.addSetting("threshold", 40)` | A setting of the sketch's own, which the page can change: a key of a letter then letters or digits, and a default, a number or a word (or a list of them). Up to 12 settings in all, counting the name, tags and a strip's five. What the page sets is kept, and wins over the default. |
| `me.setting("threshold")` | A setting's value now, converting like a state's values: `long t = me.setting("threshold");`. |
| `me.settingsVersion()` | A number that goes up whenever a setting changes, for code that keeps its own copy of one. |
| `me.blinking()` | Whether the page asked it to blink, for 3 seconds. `SceneMachineLeds` flashes by itself; another device can light or buzz something while it's true. |
| `me.paired()`, `me.name()`, `me.nickname()` | Whether it's in a room, the name it goes by now, and its nickname. |
| `me.setFirmware("hello-leds", "0.3.0")` | The sketch's firmware name and version, in its answer to `who` (`fwname=`, `fw=`) and on the setup page, so it's plain which build a device runs. With a name, it can be updated over the radio ([Firmware updates](#firmware-updates)). `me.setFirmware("0.3.0")`, a version alone, still works, with no updates. |

**The sketch's values are defaults.** What the sketch sets is where a board starts. Once the page sets a value, it's kept in flash and wins, through power cuts and reflashes; a newer sketch's default still reaches any setting the page never changed. Unpairing puts every setting back to the sketch's.

### Firmware updates

A sketch that names its firmware can be updated from the room setup page, over the radio, with no cable ([MESSAGE_FORMAT.md, "Firmware updates"](../docs/MESSAGE_FORMAT.md#firmware-updates)). The library does it all inside `newState()`: it checks the image is for this firmware and board, newer, and signed by the publisher it trusts; writes it beside the running one, a piece at a time; and switches only once all of it has come and its SHA-256 is the one signed. The device restarts on it; on the ESP32, the new image's first 30 seconds are on probation, and one that crashes or hangs is replaced by the one before.

| Call | What it does |
|---|---|
| `me.setFirmware("hello-leds", "0.3.0")` | Names the firmware: updates take only images with this name, for this board. Up to 20 characters. |
| `me.setPublisherKey(MY_KEY)` | Trusts your own publisher key instead of ours: the 65 bytes `arduino/tools/sign_image.py --public` prints, in a `const uint8_t` array. |
| `me.updateProgress()` | How far an update has got, 0 to 1, or -1 if none is under way. `SceneMachineLeds` and `SceneMachineLight` show it by themselves, dark blue rising to bright cyan (a strip fills as it goes), so nobody switches the device off meanwhile. |

**Publishing your own.** Make a key once (`openssl ecparam -name prime256v1 -genkey -noout -out publisher-key.pem`), keep it out of your repository and backed up, and give your sketch its public half (`sign_image.py --public --key publisher-key.pem`). For each release, build the image, sign it (`python3 arduino/tools/sign_image.py image.bin --name <name> --board <chip> --version <version> --key publisher-key.pem` prints its manifest entry), and put the image and a `manifest.json` listing it on any web server that sends CORS headers. A page using the SDK with `firmwareManifest` set to its address can then update your devices ([JS SDK](../js/README.md#firmware-updates)). ESP8266 images go gzipped (`.bin.gz`): its updater unpacks them, and a 1 MB board needs the room. `arduino/tools/radio_update.py` updates one device from a computer, through a hub, without a page.

**Ours** are published by `arduino/tools/release.py`, to [scenemachine.org/firmware/manifest.json](https://scenemachine.org/firmware/manifest.json): the hub, Leds and the KAUF bulb, signed with our key, beside the parts a bare ESP32 needs for its first flash, so a page can flash one over USB with [ESP Web Tools](https://esphome.github.io/esp-web-tools/) (`firmware/install/hub.json` and `leds.json`). Each release also puts the JavaScript at `scenemachine.org/sdk/v<version>/`.

**The first update needs a cable.** A board on firmware from before updates (library 0.2) takes one last flash by USB, or rescue mode for a bulb; from then on, the radio.

### Building a light

A light driven by PWM pins, like a smart bulb, is one pixel to the effects: `SceneMachineLight` runs the room's effects on it, fades and all, and shows a white (`color: '2700K'`) on its white LEDs, mixing warm and cool to match. [SceneMachineKaufBulb](examples/SceneMachineKaufBulb/README.md) is one, for KAUF's bulbs.

| Call | What it does |
|---|---|
| `light.setPins(4, 12, 14, 5, 13)` | Red, green and blue, then cool and warm white if it has them (-1 for none). |
| `light.setWhites(6600, 2800)` | The white LEDs' temperatures, in kelvin. |
| `light.setChannelLimit(0.8)` | The most any channel may be, 0 to 1. |
| `light.setPowerBudget(1)` | The most all the channels may add up to, as a share of one channel at full: 1 (the default) or less. Every frame is dimmed evenly to fit. A bulb with every LED at full can burn out; nothing from the radio can raise this. |
| `light.setInverted(true)`, `light.setFrequency(250)` | For LED drivers that light when low, and the PWM frequency. |
| `light.begin(me)`, `light.setState(me)`, `light.draw()` | As a strip's: blink on request, a new state, a frame when due. Until the first state, the light glows a low brand red, so a light just switched on is visibly alive. |

**On the ESP8266.** A device's side of the library (`SceneMachineDevice` and `SceneMachineLight`, with pairing, signing and settings) runs on the ESP8266 as well, for KAUF bulbs. The hub and LED strips stay ESP32-only.

### Building the hub

In the Arduino IDE, open File → Examples → SceneMachine → Hub, pick your board, and check its USB settings:

| Board | Settings |
|---|---|
| ESP32-S3 (XIAO S3) | USB Mode: USB-OTG (TinyUSB), USB CDC On Boot: Disabled. The hub then starts USB itself, under the name the page gives it ([HUB.md](../docs/HUB.md#the-hubs-identity)). (USB Mode: Hardware CDC and JTAG works too, under the chip's own name.) |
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

Check the effects the same way:

```
python3 arduino/tests/effects_test.py
```

It plays every case in [`docs/test-vectors/effects.json`](../docs/test-vectors/README.md#effectsjson), states arriving at set times, and checks every frame pixel for pixel, plus a sample of every math function. The JavaScript tests check the simulator against the same table. After changing an effect on purpose, `--write` puts the new frames in the table; look over the diff before committing it.

And the nicknames, whose words must be the JavaScript's, in the same order:

```
python3 arduino/tests/names_test.py
```

And a light's math (whites to the white LEDs, the eye's curve, and the limits that keep a bulb from burning out), and signing, against Python's own HMAC:

```
python3 arduino/tests/light_test.py
python3 arduino/tests/sign_test.py
```

**On real boards,** with `pip install pyserial`:

- **The two crypto libraries agree.** An ESP32 signs with mbedTLS, an ESP8266 (a KAUF bulb) with BearSSL. Flash [CryptoTest](tests/CryptoTest/CryptoTest.ino) onto one of each, and run `python3 arduino/tests/crypto_test.py --esp32 <port> --esp8266 <port>`: both sign as Python does, pass a firmware publisher's good signature and fail a changed one, and come to the same key in a key exchange.
- **Updates refuse what they should.** With a hub and a device on firmware with updates, `arduino/tools/radio_update.py` sends it an image; `--bad-sig`, `--tamper`, an older version, or another firmware's or chip's image must each be refused, saying why, with the device still on its old firmware ([SECURITY.md, "Tested"](../docs/SECURITY.md#tested) has the full list we ran).
- **A room shrugs off an attacker.** With a hub, [EventTest](tests/EventTest/EventTest.ino) on one board, HelloLeds (or the bulb's firmware) on another, and [Spoofer](tests/Spoofer/Spoofer.ino) on an ESP32 playing the attacker, run `python3 arduino/tests/security_test.py --hub <port> --events <port> --plain <port> --spoofer <port>`. It pairs the EventTest board, then forges states, a huge `seq`, an unpair and a pairing from the hub's own MAC, and plays back a recorded event; every one must be refused or flagged. It touches no other device in range, and leaves the board in no room.

Compile every sketch, examples and test tools, for every hub family (needs `arduino-cli` and the esp32 core):

```
sh arduino/tests/build.sh
```

The four boards build at the same time, and a second run only recompiles what changed. While experimenting, name just what's in hand: a sketch, a board (`s3`, `c3`, `c6` or `esp32`), or both:

```
sh arduino/tests/build.sh HelloLeds c3
```

Then flash Hub onto one board and Listener onto another, both on this computer's USB, and run the checks (needs Python 3 and `pip install pyserial`):

```
python3 arduino/tests/hub_test.py --hub /dev/cu.usbmodem1 --listener /dev/cu.usbmodem2
```

It checks the report, the 5 copies of each broadcast and their spacing, a burst taking turns, a full queue, unicasts that are and aren't acked, a device's message coming up untouched, every kind of bad request, and that reopening the port doesn't restart the hub. Add `--replug` to also check a hub on its own power through a USB replug. Every hub family in [the test set](../docs/HUB.md#tested-on-every-release) passes it before a release.

For a device, flash HelloDevice and try everything on [`examples/02-hello-device/`](../examples/02-hello-device/). For LEDs, flash HelloLeds and use [`examples/03-hello-leds/`](../examples/03-hello-leds/), with the simulated strip at the same length beside it. For events, flash [EventTest](tests/EventTest/EventTest.ino) instead: the same page logs a `tick` every 3 seconds. Unplug the hub for a few seconds, and the ticks sent meanwhile arrive once it's back, each one once.

## Open questions

- The exact keys of firmware-chunk messages (settled with updates).
- The other effects, and RGBW and warm-and-cool-white strips ([EFFECTS.md](../docs/EFFECTS.md)).
- **Long strips:** 1000 pixels take 30 ms to send on the wire (40 ms for RGBW), so a strip much past 1000 draws fewer than 30 frames a second; several pins at once would fix that. The RMT sends in the background, refilled from an interrupt every few dozen bits. Busy radio traffic could delay that interrupt and garble a frame: to test on a long strip, and the S3's RMT can use DMA if it does.
- **Cheaper frames for long strips.** Working out 1000 pixels' colors takes the loop 1 to 12 ms a frame, measured: `solid` about 1 ms; `flame` 3 ms on an S3, 4 ms on a C6; mid-fade over three layers, 8 ms on an S3 and 12 ms on a C6. On a C6: `sparkle` about 4 ms, `lightning` about 10 ms, `stripes` 13 ms with hard edges and 17 ms blended and scrolling. Every layer works out every pixel, redoing what's the same for the whole frame: `solid` and `throb` are one color on every pixel; `stripes` sorts its bands for each pixel, and `lightning` replays its burst. Working those out once a frame (a cache inside the effect, which changes no pixel) would cut most of it; a frame could also be worked out a slice at a time over several loops.
- **Unknown effects** are only noted on Serial; a device should report them, so a page can say so (EFFECTS.md, "Notes from today's firmware").
- **States from a second page:** a device keeps the last `seq` it applied, from whichever page sent it. A page whose clock is behind sends lower numbers, and is ignored until the device restarts. Pairing starts `seq` fresh, and a paired device hears only its hub, which may be enough.
- The hub firmware's version scheme, and how a hub reports that it's out of date.
