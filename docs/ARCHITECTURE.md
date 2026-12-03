# Architecture

> **Design: not built yet.** See the [roadmap](../ROADMAP.md).

The decisions behind the Scene Machine SDK, and why. The guides show how to use it: [the JavaScript SDK](../js/README.md), [the Arduino SDK](../arduino/README.md), [the message format](MESSAGE_FORMAT.md), [the hub](HUB.md).

## The goal

Someone sets up a room, adds its devices, and keeps them up to date from a web page, in a flow that can't go wrong. Then the devices follow what happens in the room: lights, props and sound react to a cue as fast as a screen does. "Show a fire effect on the ambient lights" just works, and the room knows what to send where.

## Decisions

### Transport and reliability

1. **ESP-NOW radio is required; a cloud database is an option.** Venue Wi-Fi can't be counted on: hotel-style networks with an "I agree" page, or simply no permission to add a dozen devices. So the hub reaches our devices by ESP-NOW, a radio protocol between ESP32 boards that needs no Wi-Fi network at all, and that must always work on its own. Devices that follow a cloud database directly (no hub in the path) stay an option for rooms with good Wi-Fi, untested.
2. **A room without internet is a later problem.** Rooms usually stream their music, so a room without internet is broken anyway. A local fallback through the hub can come later.
3. **The bars.**
   * **Radio:** 99.9% of commands delivered within 100 ms at the worst spot, with 12+ devices and the building Wi-Fi busy.
   * **Cloud database, if ever used:** 99.9% of cues delivered; p99 from click to device ≤ 300 ms; devices in one room within 100 ms of each other (candles flicker together), held over hours and through Wi-Fi drops.
   * Every result reports the median and p99 latency, the signal strength, and the margin left over the bar.
4. **One message format, any carrier.** Any microcontroller that can read a line of text can be a Scene Machine device (an Arduino Nano running one effect, say), and a room with poor radio can run wires instead.
   * **Messages don't depend on the transport:** the same message ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md)) over ESP-NOW, USB serial, a UART wire, perhaps RS-485 for long runs.
   * **Small enough for the smallest device:** a message fits one ESP-NOW packet (195 characters) and parses in an AVR Nano's 2 KB of RAM.
   * **Bridges:** a radio device can pass messages to wired devices on its UART (and back), so a Nano needs no radio of its own. The hub is the same idea over USB.
   * **Addressing is part of the message** (`toName`, `toType`, `toTags`), so a message means the same thing on every path, including a shared wire.
5. **A stack that survives losses.** *Draft, to be settled while building.* Even the best link loses 0.2–1% of single packets on a quiet bench ([What we measured](#what-we-measured)), and a crowded venue is worse, so the stack assumes losses and makes them harmless rather than chasing a perfect link.
   * **ESP-NOW as the default**, because it needs no venue Wi-Fi; **wired serial (UART, RS-485 for long runs) for permanent installs**, with the same firmware (decision 4).
   * **Devices follow state, not events.** Each change goes out with ×5 repeats, and the JS SDK re-sends each device's latest state (with its sequence number) about once a second, so a device that misses a change catches up within a second, on any transport ([JS SDK](../js/README.md#why-lost-packets-dont-matter)).
   * **Acks only where a miss really matters** (a lock opening): `setConfirmed()`, unicast, retried until confirmed.
   * **Margin from hardware** (see [Hardware](#hardware)).
   * **Every device reports on itself:** firmware version, signal, missed sequence numbers, uptime, reset reason. So a failure in the field explains itself.
   * **The hub picks the quietest channel at setup.**
   * **One shared comm library**, not copies per sketch ([Arduino SDK](../arduino/README.md)).

### Hub, pairing and updates

6. **The hub is the universal translator.** All device control goes through it, and each device family is a self-contained plugin, so families can be added over time.
7. **Plugins live in the page, the hub is thin.** The page knows its devices and translates a state into each device's messages, in JavaScript ([Writing a plugin](../js/README.md#writing-a-plugin)). A new plugin is a page update, not a firmware update. The hub offers a few generic pipes: send ESP-NOW, write a serial line, send UDP, make an HTTP request on the local network ([HUB.md](HUB.md)). Two exceptions:
   * **Our own devices run their effects locally.** The page sends one message, `flame` with its parameters, and the flicker never crosses the network.
   * **A native hub plugin only where a protocol can't be a simple pipe:** a Zigbee coordinator, Hue's streaming mode.
8. **The standard message is the contract.** The comm and effects libraries are one open implementation of it. A device receives `flame` with the standard parameters (color, speed, ...) and does its best: a strip runs a flame, a bulb flickers, someone's custom build does what suits it. Simple on/off devices (a fog machine) take on and off. **No capability manifest** in the first version.
9. **Updates are pushed through the hub.** The page downloads the firmware (the browser has internet) and the hub delivers it in each device's own way: over ESP-NOW in chunks for our devices, one device at a time, each saying where it got to so a lost chunk is sent again (a broadcast many share is on the [roadmap](../ROADMAP.md)), KAUF bulbs running our firmware included; the hub's own update goes over its USB line. Built in milestone 11 ([MESSAGE_FORMAT.md, "Firmware updates"](MESSAGE_FORMAT.md#firmware-updates)). **Our devices never need Wi-Fi, internet or TLS**, so they still work anywhere. Only the hub and network devices (Govee) need the venue's Wi-Fi. Other brands' devices (Govee, Hue, Sonos) get no updates from us.
10. **A version check when a room starts.** The hub asks our devices "who's there, and what firmware?", and the page can offer "New firmware for 6 devices. Install now?".
11. **Pairing goes through the hub, in the page, with no button on the device.** (Built in milestone 7; the messages are in [MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#setting-devices-up).)
    1. **Find devices:** the hub broadcasts "who's there?"; our devices in range answer with their nickname (three words made from the MAC, like `cheerful-coral-ghost`), type, firmware, settings, and whether they belong to this room, another, or none.
    2. The page lists them, each with a **Blink** button that makes it flash, so the user knows which physical device is which.
    3. The user adds one to the room, and gives it a name, tags and settings (a strip's length, color order, power limit, direction, and its place in a longer strip). The type is the sketch's.
    4. **The device keeps all of it**, in flash, and the page keeps nothing: when a hub connects, the SDK asks who's there, and the devices paired with that hub are the room. So one stock firmware goes on every strip, and a strip is measured and set up from the page, with no rebuild. Each device filters for itself, so one broadcast still reaches every device it matches. (Govee and KAUF bulbs can't keep anything, so the app's own saved list comes with them, in milestone 12.)
    5. Identity is the chip's MAC, so nothing is typed in.

    KAUF bulbs, once flashed with our firmware, are our own devices and join the same way. Govee bulbs join through their plugin instead: found on the network, then named the same way.
12. **Trust, kept light, but real.** At pairing, the hub hands the device its room key by a key exchange, and the device keeps it with its hub's MAC and the room's name (to say whose it is). From then on the device obeys only messages signed with that key and newer than the last, so neither the room next door nor a guest with a board in their pocket can drive it ([SECURITY.md](SECURITY.md), level 2, built in milestone 9). Any hub can still ask who's there, and ask it to blink. Only a device in no room can be paired: it leaves a room when its hub unpairs it, when unpaired by hand on its USB port, or when switched off and on 5 times quickly, for a hub that's gone; a reflash keeps it. A device in no room takes plain messages from anyone, so a board fresh from flashing works with the examples straight away. **Firmware updates are signed by their publisher** (ECDSA P-256), and checked before the device switches to the new image; makers sign their own builds with their own key ([SECURITY.md, "Firmware"](SECURITY.md#firmware)). No encryption for now.
13. **A flash page in the browser.** Built on Espressif's open-source browser flashing tools (ESP Web Tools / `esptool-js`): plug a board into USB, pick what it is (hub, candle, radio module), click Install. The page detects the chip (`esptool-js` reads it), offers only the images built for that family from the manifest, and handles boards behind USB-to-serial chips as well as the S3's own USB. For preflashing, for spare modules, and for recovering a board that won't boot ("hold BOOT while plugging in"). Chrome and Edge, as WebSerial is.
14. **A preflashed radio module for other people's hardware.** A small board running our firmware hears the hub over ESP-NOW and passes each message to someone else's controller over a serial wire, with status back if they want. Three wires (our TX to their RX, ground, optionally their TX to our RX, through a divider if their controller is 5 V). Their side only reads a line and acts on it, with our reference parser and effects library to copy. The radio, antenna and updates stay ours; their controller's firmware stays theirs. The same module works on a long serial cable for a wired install.

15. **Devices talk back with events and reports.** Props signal the page through the hub. **Events** (something happened: `solved`, `pressed`) are resent by the device until acknowledged and reach the page exactly once. **Reports** (how things are: a drawer open, a battery level) are sent on change and with every status, so the latest value always gets through without acks. The firmware only says what happened; what the room does about it is the page's ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#messages-from-devices)).

### Addressing

Every device has a unique **name**, a **type** and optional **tags** (`name=over-03`, `type=strip`, `tags=over,odd`). The room is implied by the hub a device is paired to. A command reaches everything by default, or narrows by name, type and tags, combined with AND ([JS SDK, "Filters"](../js/README.md#filters); [MESSAGE_FORMAT.md](MESSAGE_FORMAT.md)).

This replaces an older scheme where one name packed everything together and commands matched it by prefix (`ConStripOverOdd03`, reached by `ConStrip`).

## Hardware

What our tests found ([What we measured](#what-we-measured)).

**The hub:**

- **Recommended: a Seeed XIAO ESP32-S3** (or another well-built S3 board) with an external antenna. An S3 can also show up under its room's name over USB and speak WebUSB.
- **Any ESP32 works.** The software adapts to what each board can do, and every release is tested on an S3, a C3, a C6 and an original ESP32 ([HUB.md, "Hub boards"](HUB.md#hub-boards)). A C3 SuperMini has the least margin, and runs hot when sending a lot.
- **Hold the antenna upright**, fixed by the enclosure, so it can't be laid flat.
- **Keep it away from the laptop:** on a USB cable, raised above the lid line, never under or behind a metal laptop.
- **Keep PCBs, batteries and wiring away from the antenna**, or at least to its side, not between it and the room.
- **Check its connectors at build time:** an RP-SMA female socket has a pin; seat u.FL plugs with a click.

**The devices:**

- **XIAO ESP32-C6 (on-board antenna) or XIAO ESP32-S3 (flex antenna)**, not the C3 SuperMini. A soldered wire antenna on a C3 didn't help.
- **Antenna clear of the enclosure wall and of LEDs, batteries and wiring.**
- Devices mostly listen, so heat matters less than for the hub, but avoid sealed boxes for SuperMinis.

## What we measured

ESP-NOW broadcast trials in a house, in 2026: a hub on a laptop's USB, five kinds of board and antenna, from 1 m to about 20 m and a floor down.

1. **The hub matters most.** A XIAO S3 on its small flex antenna beat the C3 SuperMini by 10–20 dB at the hard spots.
2. **How the hub's antenna sits matters, mostly toward other floors.** A flex antenna lying flat and pointing at devices a floor below reached almost nothing; stood upright it was the best hub tested (about 15 dB better). Toward the same floor, the angle moved things only 5–7 dB.
3. **Antenna hardware fails quietly.** A plain SMA pigtail on an RP-SMA antenna (no center pin) meant a "big" antenna was barely connected and did worse than the flex. One board's u.FL socket fell off under a light press.
4. **×5 repeats work, until the link is weak.** On good links losses are single packets and ×5 rescues all of them. On weak links losses come in bursts (fades of up to 3 s), and ×5 fails. That is why the SDK also refreshes state (decision 5).
5. **A busy channel breaks weak links, not strong ones.** With ~85% of the airtime taken by a flooder, the S3 hub still delivered 99.9% with ×5; the C3 fell to 97–99%.
6. **The C3 SuperMini overheats under sustained transmitting.** As a flooder it dropped out after about a minute, three times; a XIAO C3 ran without fault. Same chip, weaker board.
7. **What sits near the antenna costs margin.** A person in the path: −5–7 dB. An aluminum laptop over the hub: −3–12 dB in every direction. A plastic enclosure with a PCB inside: −5 dB toward one device. The plastic itself: next to nothing.
8. **Among devices,** the XIAO S3 on flex and the XIAO C6 on its on-board antenna were best, the stock C3 SuperMini middling.
9. **Even a quiet bench loses 0.2–1%** of single packets, every device at once: the sender's channel (neighbors' networks on the same channel), not the boards.

## Other brands' devices

Notes for plugin authors:

- **Govee:** besides its slow cloud API, many models have a documented **LAN API**: turned on per device in the Govee Home app; found by a UDP multicast scan; controlled by small JSON messages over UDP, with no cloud and no login, usually in tens of milliseconds. A browser can't send UDP, so this goes through the hub ([example plugin](../js/README.md#example-govee-bulbs-over-their-lan-api)).
- **Philips Hue:** the Hue Bridge has a local REST API (paired by pressing its button) and a low-latency Entertainment streaming mode. Browsers can't reliably reach local devices (local-network restrictions, certificates), so again the hub.
- **Sonos:** a local control API on the network, plus a slower cloud API. The hub.
- **Zigbee:** a different radio standard from Wi-Fi (802.15.4), in the same band. **The ESP32-C6 has an 802.15.4 radio** beside its Wi-Fi, sharing one antenna by taking turns; the ESP32-H2 has one without Wi-Fi. The ESP32 Arduino core 3 has a Zigbee library for both. So a C6 hub could drive Zigbee bulbs (Hue's and IKEA's among them) with no bridge. To consider: **a hub with two microcontrollers**, an S3 for USB and the basic hub (its own name, WebUSB, ESP-NOW), wired to a C6, or a cheaper 802.15.4 chip like the H2, for Zigbee. That keeps the S3's USB features, which a C6 alone can't offer ([Hub boards](HUB.md#hub-boards)), and gives Zigbee a radio to itself instead of one taking turns with ESP-NOW.
- **Matter:** the newer local-control standard many bulbs support. Heavy on a microcontroller; later.
- **Home Assistant:** one integration there would reach hundreds of brands. Not designed yet.
- **KAUF bulbs** are a good custom-flashable bulb. They're **ESP8266**, not ESP32, so the Arduino library's device side runs on the ESP8266 too, and a flashed KAUF bulb is one of our own devices on the radio, with no Wi-Fi after the first flash ([SceneMachineKaufBulb](../arduino/examples/SceneMachineKaufBulb/README.md), milestone 10). Memory and flash are tight: most have 1 MB.
- Plugins that animate devices with no effects of their own (a Govee bulb's flicker) stream from the page through the hub, about 20 updates a second: fine for a handful.

## Under the hood

For whoever builds the JS SDK.

### Writing to the hub

- One write queue. Each write returns a promise that settles when the line is written.
- Every request to the hub carries an id and gets one answer. The SDK keeps at most the hub's `queue` requests unanswered, so the hub itself sets the pace, not a fixed delay ([HUB.md](HUB.md#one-answer-for-every-request)).
- Waiting goes through the same clock as `sm.sleep()`, so tests run instantly.
- Nothing spins when idle.

### The refresh loop

- **Every `refreshMs`,** for each plugin with `refresh` on, the SDK groups devices by the call that last set them (same `seq`) and calls `apply()` once per group with the original filter and `seq`.
- **Fades are dropped on refresh.** Devices that already have that `seq` ignore it anyway.
- **Hidden tabs:** Chrome slows timers in a hidden tab, but not in one playing audio (a running room usually plays music). To check in practice.

### Lessons from an earlier version

An earlier, private version of this system taught us what not to repeat:

- UI and globals inside the connection code. The SDK touches no DOM and no globals.
- A send queue that spins forever and returns nothing. Ours returns promises and sleeps when idle.
- Reconnecting an already-open port, and not releasing locks on disconnect.
- Taking the first remembered port (`getPorts()[0]`) instead of matching the hub.
- Decoding serial data without `stream: true`, and not splitting it into lines.
- Color byte order swapped per device ("it's grb"). A message always says `rrggbb`; a device fixes its own order.
- Effect timing done by sleeping inside the sender, with no way to cancel. Timing is the page's.
- One send slot on the hub, so a new command cut off the previous one's repeats; and a one-packet receive buffer on devices, written from the radio callback with no lock. The Arduino SDK uses a queue and a locked ring buffer.

## Open questions

- **The ESP-NOW channel when the hub is on Wi-Fi.** A radio on Wi-Fi sits on its router's channel, and ESP-NOW then has to use that channel too. So a hub that also drives network plugins makes every device follow the router's channel, which conflicts with picking the quietest channel (decision 5). Possibly the deepest technical question here.
- **Getting Wi-Fi onto the hub:** most likely sent over USB from the page at setup, with no captive portal. (KAUF bulbs need none: after their first flash they're on the radio.)
- **ESP-NOW update speed, measured** (milestone 11): a 1 MB ESP32 image in 25 to 45 seconds (about 23 to 45 KB/s), a 292 KB gzipped bulb image in 14. Lost chunks are sent again from where the device got to; an ESP32 image that crashes at start rolls back. A broadcast to many devices at once is still to try.
- **Signing keys:** the official key, held where and by whom; how a maker's key gets onto their devices.
- **Awkward networks:** moving the hub and network devices to a new Wi-Fi later; 5 GHz-only venues.
- **Refresh per plugin:** once a second suits ESP-NOW, but may be too much for a dozen bulbs over UDP. Should a plugin set its own rate?
- **Hidden-tab throttling** in practice, with and without music playing.
- **A reset with no page running.** A button on the wall that resets the room is simplest as a prop: it sends `evt=reset` and the page runs its reset sequence. But sometimes no page is connected (the hub isn't plugged in). Possible paths, none designed yet:
  - a special "reset" message telling devices to accept the next sequence number whatever it is, from paired senders only;
  - the hub stamping sequence numbers itself and holding a few fallback states, played when the reset button's event arrives and no page is connected;
  - ordering by clock time rather than by sequence number, which would need every device's clock kept in sync.
- **A room with no hub:** devices following a cloud database directly (decision 1). If it comes, it would be a different link inside the same `SceneMachine`, not a different API.
- Message-format questions are in [MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#open-questions); USB and hub questions in [HUB.md](HUB.md#open-questions).
