# The Arduino SDK

> **Design: not built yet.** This is what a device has to do, as far as we understand it today. See the [roadmap](../ROADMAP.md).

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

## The library (planned)

An ordinary Arduino library, installable from the IDE's Library Manager:

```
arduino/
  README.md            this guide
  library.properties   name, version, supported architectures
  src/
    SceneMachine.h     include this one
    ...                  the line parser, the comm layer, the effects (LedManager and its effects)
  examples/
    Hub/               the hub firmware (docs/HUB.md)
    Candle/            an LED device: effects on a strip or candle
    RadioModule/       the radio-to-serial bridge for other controllers (ARCHITECTURE.md, decision 14)
  tests/               the parser against docs/test-vectors/, compiled for the computer
```

The examples show up in the Arduino IDE under File → Examples. A device sketch will be a few lines: set the LED pin and count, choose the effects, call the library from `setup()` and `loop()`.

## Open questions

- The exact keys of `who`, pairing, unpairing and firmware-chunk lines (settled with pairing and updates).
- Which effects ship in the first version, and their keys ([EFFECTS.md](../docs/EFFECTS.md)).
- How the parser's tests run on a computer without hardware.
