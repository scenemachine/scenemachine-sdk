# Security

What could go wrong when a room's lights, locks and props take orders over the radio, and what we do about it.

> **An investigation** (milestone 8). What's built today is [level 1](#level-1-accidents). [Level 2](#level-2-a-savvy-guest) is designed here and comes with milestone 9 ([roadmap](../ROADMAP.md)). [Level 3](#level-3-a-determined-expert) is written up so the choices are on record, not planned.

Why bother, for an escape room? Because the radio is open. Anyone within range with a $5 ESP32 board hears every broadcast as plain text, and the message format is published ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md)), so nobody even has to work it out. Most of the time the only harm is a light that flickers wrong. But a room's maglock takes `locked=0`, and a room's ending runs on `evt=solved`, and those are exactly what a player with a board in their pocket would want to send.

So this page works up through three kinds of trouble, from the likely to the unlikely. Each level says what it stops, and what it costs on the boards and on the wire, measured on our own boards.

## Three levels

| Level | Who | What they have | Stopped by |
|---|---|---|---|
| 1. Accidents | the room next door, a second page, a wrong click | our own software, used as meant | pairing: a device obeys only its own hub (built) |
| 2. A savvy guest | a player or rival who wants to cheat a puzzle or pull a prank | an ESP32, our open docs, an evening | signed messages, counters, a room key handed over by a key exchange (milestone 9) |
| 3. A determined expert | someone with time, tools and a reason | a radio lab, the patience to take a board apart | encryption, a pairing code, protected flash (written up only) |

Some things no level stops, and the room has to be built for them ([Always](#always-whatever-the-level)).

## The risks

| Risk | How it's done | Today | Level 2 |
|---|---|---|---|
| **Driving another room** by accident | two rooms side by side, both broadcasting | stopped: a paired device takes states only from its own hub's MAC | stopped |
| **Forged states** | a board sets its MAC to the hub's (one call: `esp_wifi_set_mac()`) and sends `seq=...&toName=vault-lock&locked=0` | open: the MAC is only an address, not proof | stopped: the message isn't signed with the room key |
| **Freezing the room** | one forged state with `seq=999999999999`: every device then ignores the page's real states, whose numbers are lower, until it restarts | open, and easy: one packet | stopped: it can't be signed |
| **Fake events** | `evt=solved` from a prop's MAC runs the room's ending | open | stopped: the hub checks the signature |
| **Replayed events** | record tonight's real `evt=solved`, play it back next week mid-game | open | stopped: its counter is old ([Counters](#counters)) |
| **Replayed setup messages** | an old `unpair=1` drops a device that was paired again since; an old `cfg=1&keep=1&pixels=30` shortens a strip for good | open | stopped: their counters are old |
| **Taking devices** | a stranger's hub pairs a room's devices to itself | open: any hub can take a device, with only a warning on the page | stopped: only unpaired devices can be paired ([Taking a device](#taking-a-device)) |
| **Reading the room** | listening to the radio: which lights do what, when a lock opens | open | still open: signing hides nothing (level 3) |
| **Jamming** | a strong transmitter on the channel | open | still open: [fail safe](#always-whatever-the-level) |
| **Bad firmware** | an image that takes a device over for good | (no updates yet) | images signed by their publisher (milestone 11, [ARCHITECTURE.md](ARCHITECTURE.md#hub-pairing-and-updates) decision 12) |

## Level 1: accidents

Built in milestone 7 ([MESSAGE_FORMAT.md, "Setting devices up"](MESSAGE_FORMAT.md#setting-devices-up)):

- A paired device keeps its hub's MAC, and takes states, settings and unpairing only from that hub. Two rooms side by side, each with its own hub, can't drive each other's lights.
- A device in another room shows up on the setup page as such, and taking it needs a second click.

What's left at this level is a person clicking the wrong thing, which is the setup page's job: say whose a device is, and make it blink before it's taken.

It also leaves one accident open: **a page whose clock runs ahead.** `seq` comes from the page's clock, so a page with its clock an hour fast sends numbers that the next, correct page can't beat for an hour. Signing doesn't help (that page is trusted). A device could refuse a `seq` that leaps too far ahead of the last, or the hub could stamp sequence numbers itself; to settle when level 2 is built.

## Level 2: a savvy guest

The guest has an ESP32, has read these docs, and is in range. They can hear everything, and send anything, from any MAC they like. What they don't have is the room key.

### Signatures

Every message gets a **signature**, a short tag worked out from the message's exact text and the room key, with the standard method for it, HMAC-SHA256:

```
seq=1043&toName=vault-lock&locked=1&sig=01TGnGmd
```

The device takes `&sig=...` off, works out the tag of the rest with its own copy of the key, and acts only if the two match.

- **It's different for every message.** Change one character, `locked=1` to `locked=0`, and the right tag is a completely different one. The same goes for `seq=1043` and `seq=1044`, so no two messages share a tag.
- **It can't be made without the key.** A guest who copies a message and changes it has the wrong tag, and the right one can't be worked out from any number of signed messages heard.
- **It's 8 characters:** the first 6 bytes of the HMAC, written in letters, digits, `-` and `_`, which a message can carry. 6 bytes is 48 bits. That's far less than the full 32 bytes, but a forger can't test guesses on their own computer: each guess has to go over the air and be tried by a device. At 1,000 guesses a second, trying them all would take about 9,000 years. With `&sig=`, it's 13 characters on each message.
- **It hides nothing.** Anyone can still read `locked=1`; they just can't make a message the devices will take. That's what level 3's encryption is for.

### Counters

A signature proves a message was made with the key. It doesn't prove it's new: a recording played back carries a valid signature. So every signed message also carries a number that only goes up:

- **States have `seq` already.** A device takes only a `seq` higher than the last, so a replayed old state is ignored, and a replayed current one changes nothing (the page resends it every second anyway).
- **Everything else gets `ctr`**: pair, settings, blink, unpair, and the events and reports devices send back. Each sender counts up, and each receiver keeps the last it took from each sender and drops anything not newer.
- **Counters survive restarts.** A device keeps its counter in flash, so it never starts again lower; the hub keeps the last counter it took from each device, so a recording of last week's `evt=solved` is old even after the page was reloaded. (Today's `es` numbers, which the page uses to drop repeated events, start at random each boot and are remembered only by the page, for a few events: fine for repeats, useless against a recording.)
- Why not a timestamp instead? It needs every board's clock to agree, and ours don't.

### The room key

**The hub holds it.** The hub makes a random 32-byte key when a room is set up, keeps it in flash, signs everything it sends, and checks everything devices send back before passing it to the page. The page, the website and the laptop never see it.

- So the SDK and its pages need no secrets, and nothing changes for someone building a page.
- A setup page can offer **"New room key"**: the hub makes a new one, and the room's devices are paired again.
- A dead hub takes the key with it, so its room is paired again ([Taking a device](#taking-a-device)). A stolen hub works in its room until its key is replaced.

Each paired device keeps the key too, in flash, because each checks the signatures itself. A broadcast is checked by every device that hears it, with one key, so one packet still reaches a whole room.

### Handing over the key

At pairing, the hub has to give the key to a device, over the radio, with no cable and no button. Sent as it is, anyone listening at that moment, or a board someone left hidden in the room, would have it for good. So the two first agree on a secret nobody listening can work out:

1. The device's `iam` carries a public key: half of an **X25519** key pair it has just made (a standard key exchange, in the ESP32's built-in mbedTLS library).
2. The hub's `pair` carries its own public key, and the room key, locked with the secret the two now share.
3. The device works out the same shared secret from the hub's public key, unlocks the room key, and keeps it.

Someone who hears both messages has two public keys, and no way to the secret between them. Each public key is 32 bytes, 43 characters in a message.

The one way in left is to **pretend to be the hub, during the pairing itself**: answering an unpaired device first, or standing between the two. Level 3 covers it.

### Taking a device

Once messages are signed, any hub being able to take any device would undo the rest: a stranger's hub could simply take a room's lock. So, from milestone 9:

- **Only unpaired devices can be paired.** A device in another room has to leave it first.
- **A device leaves a room** when its own hub unpairs it (the normal way), when `unpair=1` is typed into its USB port, or by a **power-cycle reset**: switched off and on 5 times, each time on for under 5 seconds. That last one is for a hub that's dead or lost. It needs someone at the device's power, the room's breaker or a strip's supply, but no tools, ladder or laptop, and it can't happen by accident in normal use.
- So **"Take all", after a hub swap,** becomes: reset the room's devices at the breaker, then add them all.

This replaces milestone 7's "any hub can take a device, with a warning".

### What it costs

Measured on our test boards (esp32 core 3.3.7, ESP-IDF 5.5), signing the longest realistic message, an eight-band `stripes` state of 164 characters:

| | ESP32-S3 | ESP32-C6 | original ESP32 |
|---|---|---|---|
| HMAC-SHA256, one message | 0.11 ms | 0.12 ms | 0.19 ms |
| X25519, making a key pair | 91 ms | 124 ms | 120 ms |
| X25519, the shared secret | 92 ms | 131 ms | 120 ms |

- **Signing is free in practice:** a fifth of a millisecond at most, on every message, where a frame of 1000 pixels takes 3 to 12 ms to work out ([arduino/README.md](../arduino/README.md#open-questions)). The C3 is the same kind of chip as the C6, at the same speed.
- **The key exchange** takes about a quarter of a second, once per pairing, on each side.
- **Flash:** about 1.7 KB on a C3 and 1.4 KB on an original ESP32, because Wi-Fi already brings in the mbedTLS library.
- **The wire:** 13 characters on a state (`&sig=` and the tag), and about 20 on other messages, which carry a `ctr` too. A full eight-band `stripes` state, about 175 of today's 195 characters, would no longer fit with a long filter. But every one of our boards reports **ESP-NOW v2**, whose packets carry up to 1,470 bytes (`ESP_NOW_MAX_DATA_LEN_V2`), so the limit can grow with signing. (A board on ESP-NOW v1 still takes v2 packets up to 250 bytes.)

## Level 3: a determined expert

Someone with time and tools, after a particular room. None of this is planned; it's here so the choices are on record.

- **Hiding the messages.** ESP-NOW can encrypt messages to one device (each peer gets a key, CCMP), but not broadcasts, which are most of a room's traffic. Broadcasts could be encrypted by us instead (AES, with the room key and the counter), at about the cost of signing. It would hide which lock opened when; whether that's worth hiding in an escape room is doubtful.
- **Impersonating the hub at pairing.** The hole level 2 leaves. The usual answer: both sides work out a short code from their shared secret, the page shows it ("4 1 7"), and the device blinks it, so a person can see they match before the pairing is kept. It brings back a moment of attention at pairing, but no button.
- **One device's key is everyone's.** Every paired device holds the room key, so someone who takes a strip off the ceiling and reads its flash can sign as the hub. Two answers, both costly: protect the flash (the ESP32's flash encryption and secure boot, which make a board much harder to recover or reflash), or sign the hub's messages with a key only the hub has (Ed25519 signatures, which devices can check without being able to make; slower than an HMAC, and 86 characters each, so they'd need ESP-NOW v2's bigger packets; to measure).
- **Changing the key now and then,** so a key that leaked stops working. Automatic re-pairing in the background, with the hub handing out each new key under the old one.
- **Jamming** stays out of reach at every level.

## Always, whatever the level

- **Fail safe.** Nothing that keeps people safe may depend on the radio. A maglock must open when it loses power, as fire codes require, and an exit must never need a message to open. Jamming, a dead hub, or a dropped packet must leave the room safe, if not playable.
- **Whoever runs the hub runs the room.** The hub signs whatever comes down its USB cable, so the laptop running the room's page, and whoever can open it, is trusted completely. Browsers help: a web page can open the hub's port only after a person grants it, site by site. Who may open the room's page at all is the app's business (its logins), not the SDK's.
- **A device's own USB port is trusted too.** Anything typed into it is obeyed, which is how a device is unpaired by hand. Someone with a cable at the device is already past every defense above.
- **Firmware updates must be signed** by their publisher and checked before a device switches to the new image (milestone 11), or every other defense can be replaced with one update.

## Open questions

- **The clock-ahead page** ([Level 1](#level-1-accidents)): cap how far `seq` may jump, or have the hub stamp it?
- **Bigger packets:** move to ESP-NOW v2 with signing, and with it raise the 195-character limit? It needs every device on a v2-capable core, which ours all are.
- **Devices that aren't ours:** a partner's controller on our radio module (decision 14) gets messages already checked by the module, which would need the room key; KAUF and Govee bulbs have their own security, or none, on the venue's Wi-Fi.
- **Where the hub's key lives, exactly:** in the hub's normal flash it can be read by anyone who takes the hub and has a USB cable. Fine for level 2; level 3 would want flash encryption on the hub at least.
