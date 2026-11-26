# The Arduino SDK

> **Design: not built yet.** This is what a device has to do, as far as we understand it today. See the [roadmap](../ROADMAP.md).

The Arduino library for building Scene Machine devices and the hub on ESP32 boards, and the reference for anyone building a device another way. Anything that can read a line of text and do the right thing can be a device ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 4).

## What a device does

- **Parse one key=value line** of up to 195 characters ([WIREFORMAT.md](../docs/WIREFORMAT.md)), small enough for an AVR Nano, using the short wire keys (`e`, `c`, `s`, …).
- **Read lists** with one routine, by walking a value's commas in place with no memory set aside. The same routine reads the tags in `to=` and in a pair line, and color and position lists in props. A single value is a one-item list.
- **Match `to=`** against its stored name, type and tags. Ignore the line if it doesn't match. No `to` means every device.
- **Apply a `seq` only if it's newer** than the last applied. Store the last applied per hub, and start fresh when paired.
- **Replace its state** with the line's props, defaults for the rest. Run `fade` locally, so transitions are smooth.
- **Read positions** given as `50%` against its own LED count (`floor(percent × numLeds / 100)`, ranges half-open), and plain numbers as pixel indexes.
- **Answer `ack=1`** with `ack=<seq>&name=<name>`.
- **Answer `who`** with its id, kind, board, firmware, and whether it's paired (and to whom).
- **Store its name, type, tags and hub id** from a pair line, and obey only that hub ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 12).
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
- **Hub:** XIAO ESP32-S3 with an external antenna, upright ([HUB.md](../docs/HUB.md)).
- **Wired-only devices:** anything with a UART, an AVR Nano included.

## The library (planned)

An ordinary Arduino library, installable from the IDE's Library Manager:

```
arduino/
  README.md            this guide
  library.properties   name, version, supported architectures
  src/
    SceneMachine.h     include this one
    …                  the line parser, the comm layer, the effects (LedManager and its effects)
  examples/
    Hub/               the hub firmware (docs/HUB.md)
    Candle/            an LED device: effects on a strip or candle
    RadioModule/       the radio-to-serial bridge for other controllers (ARCHITECTURE.md, decision 14)
  tests/               the parser against docs/test-vectors/, compiled for the computer
```

The examples show up in the Arduino IDE under File → Examples. A device sketch will be a few lines: set the LED pin and count, choose the effects, call the library from `setup()` and `loop()`.

## Open questions

- The exact keys of `who`, pairing, unpairing and firmware-chunk lines (settled with pairing and updates).
- Which effects ship in the first version, and their props, before the short-key table is fixed ([WIREFORMAT.md](../docs/WIREFORMAT.md#open-questions)).
- How the parser's tests run on a computer without hardware.
