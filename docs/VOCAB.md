# Vocabulary

What each word means in these docs. When a word here is used elsewhere, it means exactly this.

## The pieces

- **Room:** one space with its own hub and devices: an escape room, a Jubensha table, a haunt, a living room. The SDK talks to one room at a time.
- **Hub:** the small ESP32 board on the browser's USB that carries everything to and from the room's devices ([HUB.md](HUB.md)). Any ESP32 can be one; an S3 is recommended ([Hub boards](HUB.md#hub-boards)).
- **Device:** anything in the room the SDK can drive or hear from: an LED strip, a candle, a bulb, a fog machine, a lock, a keypad. Ours run the [Arduino SDK](../arduino/README.md); other brands' are reached through plugins.
- **Prop:** a device players interact with (a keypad, a drawer, a lock), usually one that talks back with events and reports. Every prop is a device.
- **Page:** the web page (your app) that uses the SDK. It decides what the room should look like and when, and owns the UI, storage and timing.
- **Operator:** the person running the room from the page.
- **Plugin:** a class that teaches the SDK one family of devices (our own, Govee, ...): how to find them, send them a state and hear back from them ([Writing a plugin](../js/README.md#writing-a-plugin)).
- **Simulated device:** a device that exists only on the page, drawn on a canvas, such as a strip from `SimulatedLedsPlugin` ([js/README.md](../js/README.md#simulated-leds)). It has a name and tags like a real one, so the same `set()` can reach both.
- **Pipe:** one of the four ways a plugin reaches hardware through the hub: `espnow`, `serial`, `http`, `udp` ([HUB.md](HUB.md#the-four-pipes)).
- **Request** and **answer:** a request is one text line the SDK sends the hub over USB (`espnow id=7 * seq=...`); the answer is the one JSON line the hub sends back when it's done, with the same id ([HUB.md](HUB.md#one-answer-for-every-request)).
- **Problem:** why a page has no hub right now, as a short code: `none`, `busy`, `lost`, `not-a-hub`, `no-answer`, `cancelled`, `no-usb` ([js/README.md](../js/README.md#connecting)).
- **Hub report:** the JSON line where the hub says what it is and how it's doing: its chip, how it reaches USB, its MAC and channel, its queue size ([HUB.md](HUB.md#the-report)). Not to be confused with a device's `rep=1` report.
- **SDK:** this project's code: the JavaScript SDK in `js/`, the Arduino SDK in `arduino/`, and the hub firmware.

## Talking to devices

- **State:** what a device should be right now, as a plain object of keys and **values** (`{ effect: 'flame', color: '#ff3300' }`). A state replaces the device's whole previous state.
- **Values:** the keys and values in a state (`color: '#ff3300'`, `locked: false`), the same pairs that become `key=value` in a message. Code calls the object `values` (`set(filter, values)`), so "prop" only ever means a prop in the room.
- **Color:** the light a state asks for: `'#rrggbb'`, or a **white** given by its temperature in kelvin (`'2700K'` warm, `'6500K'` daylight). Each device turns it into its own LEDs.
- **Brightness:** how bright, from 0 to 1, applied to whatever is lit.
- **Effect:** what an LED device shows (`solid`, `flame`, `stripes` and the rest; [EFFECTS.md](EFFECTS.md#the-list)), run on the device itself.
- **Sequence:** several states sent over time by the page, such as a lightning strike followed by a slow fade. Anything more elaborate than one effect is a sequence.
- **Fade:** how long a device takes to reach a new state, in milliseconds. It belongs to the change, not the state.
- **Layer:** one effect showing on a device, and when it started. A state with a fade comes in as a new layer over the ones before, which keep running until it covers them ([EFFECTS.md](EFFECTS.md#how-they-run)).
- **Frame:** every pixel's color at one moment. A device draws up to 30 a second.
- **Default:** what a device shows for any key a state doesn't name. A device's defaults are its own.
- **Filter:** which devices a call reaches: `{}` for every device, or narrowed by `name`, `type` and `tags`, combined with AND ([Filters](../js/README.md#filters)).
- **Name, type, tags:** how a device is addressed. A **name** is unique in the room (`over-03`); a **type** says what it is (`led` for a strip of LEDs, `bulb`, `lock`); **tags** group devices (`over`, `odd`).
- **Confirmed:** sent with a request for a "got it" from each device (`setConfirmed()`), and awaited.
- **Refresh:** the SDK re-sending each device's latest state about once a second, so a device that missed one catches up.
- **`seq` (sequence number):** the number `SceneMachine` gives every state it sends, always higher than the last. A device applies only a `seq` newer than the last it applied, so repeats and refreshes are harmless.

## Hearing from devices

- **Event:** a device telling the page something happened, once (`solved`, `pressed`). Resent until acknowledged, and delivered to the page exactly once.
- **Report:** a device telling the page how things are now (`drawer: 'open'`, `battery: 40`). Sent on change and with every status; never acknowledged.
- **`es` (event number):** a device's own number for each event, so repeats can be dropped.
- **Ack:** an acknowledgement. Devices send `ack=<seq>` for a confirmed state; the SDK sends `got=<es>` for an event.

## Messages

- **Message:** one short piece of text our devices send and receive, such as `seq=1042&toTags=odd&effect=flame`: a URL query string without the `?`, and never with escapes. At most 195 characters. The same on every carrier: the radio, USB or a serial cable.
- **Message format:** the rules every message follows ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md)).
- **Line:** one line of text on a serial port, ended by a newline: the hub's requests and answers on USB, or what's typed into a Serial Monitor. A message sent over a cable travels as one line, but "line" never means the message itself.
- **Key, value:** the two halves of each `key=value` part of a message, and of each entry in a state's values.
- **Reserved key:** a key the SDK and devices use for their own bookkeeping, so a state can't use it for a value of its own: `seq` (the sequence number), `toName`, `toType`, `toTags` (the filter), `ack` and `got` (acknowledgements), `evt` and `es` (events), `rep` (reports). `set({}, { seq: 5 })` is refused with a `TypeError`. Every other key is free for effects and custom devices.
- **List:** several values in one, comma-separated (`colors=ffff00,ff0080`).
- **`toName`, `toType`, `toTags`:** the filter in a message: whom it's for, by name, type and tags. No filter keys means every device.
- **Percentage:** a position along a strip as a share of its length (`50%`), which each device turns into its own pixel.
- **Test vectors:** the shared table of objects, the exact messages they must give, and the exact errors, that both the JS and the Arduino code are tested against.

## Setting up

- **Discover:** ask who's there: every device in range answers, saying whether it's in this room, another, or none.
- **Identify:** make one device blink, so you know which physical device it is.
- **Pair:** add a device to the room, with no button on the device. It keeps its hub's MAC and the room's name, and from then on obeys only that hub. **Unpair** lets it go.
- **Nickname:** the name every board has from the start, three words made from its MAC, like `cheerful-coral-ghost` ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#nicknames)). A device goes by it until it's given a name.
- **Setting:** something about a device the page can change and the device keeps in flash: its name and tags, a strip's `pin`, `pixels`, `order`, `power`, `reversed` and `window`, or a sketch's own (`me.addSetting()`). The sketch gives each one's default; what the page sets wins. **Keep** means writing them to flash, so they last; a setting can be changed without keeping it, to try it out.
- **Signature:** a short tag on a message, worked out from its exact text and the room key, which proves it came from someone with the key ([SECURITY.md](SECURITY.md#signatures)). The hub and paired devices sign everything they send.
- **Room key:** the secret a hub and its paired devices share, to sign and check messages. The hub makes it, and hands it to each device at pairing.
- **Counter:** a number on every signed message that only goes up (`seq` on states, `ctr` on the rest), so a recording played back is recognized as old.
- **Window:** where one strip sits in a longer run made of several, each on its own board: its start and the run's whole length, so effects draw across the whole run.
- **Hub identity:** the name, room id and landing page a hub stores, so it shows up under its room's name and the SDK can tell it's the right hub ([HUB.md](HUB.md#the-hubs-identity)).
- **Manifest:** the small JSON file listing the latest firmware for each firmware name and board ([Firmware updates](../js/README.md#firmware-updates)).
- **Firmware name:** what a sketch says its firmware is (`me.setFirmware("kauf-bulb", "0.3.0")`): an update takes only images with its own name, for its own board.
- **Publisher:** whoever builds and signs firmware images, with a private key only they hold. A device trusts one publisher's public key: ours, or a maker's ([SECURITY.md](SECURITY.md#firmware)).
- **Chunk:** one radio packet of a firmware image, up to 240 bytes, with where it goes ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#firmware-updates)).
- **Probation:** an ESP32's first 30 seconds on a new image. One that crashes or hangs meanwhile is replaced by the image before.

## Radio and USB

- **ESP-NOW:** a radio protocol between ESP32 boards that needs no Wi-Fi network. How the hub reaches our devices.
- **Broadcast:** one radio packet heard by every device in range. **Unicast:** one sent to a single device's MAC, which the radio acknowledges.
- **×5:** sending each broadcast five times, 8 ms apart, to ride out single lost packets.
- **MAC:** a chip's hardware address; how our devices are identified.
- **WebSerial, WebUSB:** the two browser APIs the SDK uses to reach a hub over USB. The SDK picks one itself ([The USB link](HUB.md#the-usb-link)).
- **USB-OTG:** the USB controller in S2 and S3 chips that lets a hub choose its own USB name and offer WebUSB.
- **AVR:** the family of small 8-bit chips in the classic Arduinos, like the Nano and the UNO R3 (an ATmega328P: 16 MHz, 2 KB of RAM, no radio). Not every Arduino is one: the UNO R4 is an ARM chip, and the ESP32s are a family of their own. The message format fits an AVR, but the Arduino SDK doesn't run on one yet ([roadmap](../ROADMAP.md#later-and-open-questions)).
