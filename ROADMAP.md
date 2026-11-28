# Roadmap

From no hardware to a whole room, one milestone at a time. Each one works on its own and is ticked when it lands.

- [x] **1. The message format.** `js/internal/message.mjs` (`toMessage()` and `fromMessage()`), the shared test vectors in `docs/test-vectors/`, the tiny test runner, round-trip and fuzz tests. ([MESSAGE_FORMAT.md](docs/MESSAGE_FORMAT.md))
- [x] **2. The core.** The emitter, the device registry, filters, replace semantics, sequence numbers and the refresh loop, all running against a fake hub. `SceneMachine` takes shape.
- [x] **3. The hub firmware.** `arduino/examples/Hub/`: the USB protocol and the ESP-NOW pipe, with ×5 repeats that never cut each other off, built and tested for every hub family: S3, C3, C6 and an original ESP32. ([HUB.md](docs/HUB.md#hub-boards))
- [x] **4. The USB link.** WebSerial with every kind of hub (S3 and C3/C6 USB, and USB-to-serial chips), reconnecting after a replug or reload, and the first example, `examples/01-connect/`. `connect()` always asks `hub status`, paces on the hub's answers, and never touches DTR or RTS ([HUB.md](docs/HUB.md#notes-for-the-usb-link)).
- [x] **5. The first device.** The Arduino library's message parser (`SceneMachineMessage`, tested against the shared vectors on a computer) and the device layer (`SceneMachineDevice`: filters, `seq`, acks, reports, and events resent until answered), and the smallest device, `arduino/examples/HelloDevice/` with `examples/02-hello-device/`: a page lights a board's own LED, and sees its BOOT button held down, live. ([Arduino SDK](arduino/README.md#building-a-device))
- [ ] **6. The candle.** Three pixels on a C3 SuperMini, and the first effects, run on the device ([EFFECTS.md](docs/EFFECTS.md)); which ones is settled when it's planned. A button on it sends an event back to the page.
- [ ] **7. Pairing.** The hub named after its room (`setHubIdentity()`); who's there, Blink, name and tags stored on the device, obeying only its hub. Enough to build a room setup page.
- [ ] **8. Other brands.** The Govee (LAN) and KAUF plugins.
- [ ] **9. Firmware updates.** The manifest, signed images, chunked ESP-NOW delivery with resume and rollback; HTTP for KAUF.
- [ ] **10. WebUSB.** The hub's vendor interface, and the SDK choosing WebUSB where it's best. Phones join in.

To revisit once the milestones are working: a **happy-path example**, the least code that makes a nice Scene Machine page, for a newcomer in a hurry. Building it will show which of `01-connect`'s helper code (turning problem codes into words, the try/catch around `connect()`) is overkill for a first page, and which belongs in the SDK itself.

Later: Philips Hue, Sonos, Zigbee from a C6 hub, Matter, Home Assistant, the radio module for other controllers, the browser flash page, npm, and the Arduino Library Manager (through a mirror repository, since it wants a library at a repository's root).
