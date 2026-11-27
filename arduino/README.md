# The Arduino SDK

> **Partly built.** The library's radio layer and the hub firmware are here; the device side below is still design, as far as we understand it today. See the [roadmap](../ROADMAP.md).

The Arduino library for building Scene Machine devices and the hub on ESP32 boards, and the reference for anyone building a device another way. Anything that can read a line of text and do the right thing can be a device ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 4).

## What a device does

- **Parse one key=value line** of up to 195 characters ([WIREFORMAT.md](../docs/WIREFORMAT.md)), small enough for an AVR Nano, with the same readable keys as JavaScript (`effect`, `colors`, `starts`, ...).
- **Read lists** with one routine, by walking a value's commas in place with no memory set aside. The same routine reads the tags in `toTags=` and in a pair line, and color and position lists in values. A single value is a one-item list.
- **Match the filter keys** `toName`, `toType` and `toTags` (all of them) against what it stored at pairing. Ignore the line if any present key doesn't match. No filter keys means every device.
- **Apply a `seq` only if it's newer** than the last applied. Store the last applied per hub, and start fresh when paired. Keep it in a 64-bit number (`uint64_t`): a `seq` can go up to 999,999,999,999, so 32 bits would overflow in 2039.
- **Replace its state** with the line's values, defaults for the rest. Run `fade` locally, so transitions are smooth.
- **Turn colors into its own LEDs:** a color (`ff8800`) or a white (`2700k`), scaled by `brightness`, mapped to however it's built: RGB, RGBW with a known white temperature, or warm and cool whites. Helpers in the library do the math (`rgbToRgbw()`, `kelvinToRgb()`); the device's LED layout is a setting in its sketch ([WIREFORMAT.md](../docs/WIREFORMAT.md#color-and-white)).
- **Read positions** given as `50%` against its own LED count (`floor(percent × numLeds / 100)`, ranges half-open), and plain numbers as pixel indexes.
- **Answer `ack=1`** with `ack=<seq>&name=<name>`.
- **Shrug off lines it doesn't understand** on its USB serial port, `hub status` in particular: the SDK sends it to every board it may use, to find the hub ([HUB.md](../docs/HUB.md#the-usb-link)). A device may answer with an error line, or say nothing; it must not act on it.
- **Send events** (`evt=solved&es=<n>`) when something happens, and resend each until the hub answers `got=<n>`: every 250 ms for 2 s, then every 2 s, keeping up to 8 in order ([WIREFORMAT.md](../docs/WIREFORMAT.md#lines-from-devices)).
- **Send reports** (`rep=1&...`, all current values) whenever one changes, and again with each status message.
- **Answer `who`** with its id, kind, board, firmware, and whether it's paired (and to whom).
- **Store its name, type, tags and hub id** from a pair line, in flash so they survive a power cut, and obey only that hub ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 12). They're what the device matches `toName`, `toType` and `toTags` against, so a device that hasn't been paired, or was reset, acts only on lines with no filter. It reports them in its `who` answer and status, so the SDK can resend them if they've drifted from the room's saved list.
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
- **Wired-only devices:** anything with a UART, an AVR Nano included.

## The library

An ordinary Arduino library. This folder, `arduino/`, is the library itself:

```
arduino/
  README.md              this guide
  library.properties     its name, version and supported boards
  src/
    SceneMachine.h       include this one
    SceneMachineRadio.*  ESP-NOW, set up the way our tests found best
    SceneMachineHub.*    the hub: the USB protocol and the radio pipe
    SceneMachineUsb.*    which kind of USB the board has, and a USB fix
  examples/
    Hub/                 the hub firmware (docs/HUB.md)
    Listener/            a test tool: prints everything it hears on the radio
  tests/
    build.sh             compiles every example for every hub family
    hub_test.py          checks a real hub, with a Listener board beside it
```

Planned beside them: the line parser and the comm layer for devices, the effects, a `Candle` example, and `RadioModule`, the radio-to-serial bridge for other controllers (ARCHITECTURE.md, decision 14).

**To install it,** copy this `arduino/` folder into your Arduino `libraries` folder and rename it `SceneMachine`, or zip it and use Sketch → Include Library → Add .ZIP Library. The examples then show up under File → Examples → SceneMachine. (The Library Manager wants a library at the root of its own repository, so listing it there will need a small mirror repository; see the [roadmap](../ROADMAP.md).)

**Examples stay small.** A real prop has more to it than an example should: battery care, charging, its exact pins. That firmware lives in its own project and builds on this library. The exception is the **Hub**: its example is the real hub firmware, the same on every hub, so the SDK can rely on what a hub does.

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

Compile every example for every hub family (needs `arduino-cli` and the esp32 core):

```
sh arduino/tests/build.sh
```

Then flash Hub onto one board and Listener onto another, both on this computer's USB, and run the checks (needs Python 3 and `pip install pyserial`):

```
python3 arduino/tests/hub_test.py --hub /dev/cu.usbmodem1 --listener /dev/cu.usbmodem2
```

It checks the report, the 5 copies of each broadcast and their spacing, a burst taking turns, a full queue, unicasts that are and aren't acked, a device's line coming up untouched, every kind of bad request, and that reopening the port doesn't restart the hub. Add `--replug` to also check a hub on its own power through a USB replug. Every hub family in [the test set](../docs/HUB.md#tested-on-every-release) passes it before a release.

## Open questions

- The exact keys of `who`, pairing, unpairing and firmware-chunk lines (settled with pairing and updates).
- Which effects ship in the first version, and their keys ([EFFECTS.md](../docs/EFFECTS.md)).
- How the parser's tests run on a computer without hardware.
- The hub firmware's version scheme, and how a hub reports that it's out of date.
