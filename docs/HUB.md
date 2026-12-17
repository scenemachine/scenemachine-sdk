# The hub

> **Partly built.** The firmware and its radio pipe are in [arduino/examples/Hub/](../arduino/examples/Hub/). The hub's identity is built (its USB name and landing page on S2 and S3 hubs); the other pipes and WebUSB's own link are still design. See the [roadmap](../ROADMAP.md).

The hub is a small ESP32 board on the browser's USB. It's how a web page reaches everything in the room: our devices by ESP-NOW radio, wired devices by serial, and other brands' devices on the local network. It stays thin: the page decides what to send, and the hub just carries it ([ARCHITECTURE.md](ARCHITECTURE.md), decisions 6 and 7).

Its firmware is an example sketch in the [Arduino library](../arduino/README.md) (`arduino/examples/Hub/`), so anyone can build and flash their own. It isn't a cut-down example: it's the real hub firmware, the same on every hub. We recommend a Seeed XIAO ESP32-S3 with an external antenna, held upright ([ARCHITECTURE.md, "Hardware"](ARCHITECTURE.md#hardware)), but any ESP32 board can be a hub. The software adapts to what the board can do (below).

## Hub boards

Every ESP32 has the radio a hub needs. What differs is how it connects to USB, and that decides which extras it gets:

| Board family | Connects to USB through | Chooser shows | Own name (`setHubIdentity`) | WebUSB | Room check |
|---|---|---|---|---|---|
| **ESP32-S3** (XIAO S3, recommended), ESP32-S2 | its own USB-OTG controller | "Scene Machine - Choshu North" | yes | yes, with the vendor interface | yes |
| **ESP32-C3, ESP32-C6, ESP32-H2** (XIAO C3/C6, C3 SuperMini) | the chip's fixed USB-serial port | "USB JTAG/serial debug unit" | no | no | yes |
| **The original ESP32** (DevKit boards and many clones) | a separate USB-to-serial chip: CP210x, CH340/CH9102 or FTDI | the chip maker's name ("CP2102 USB to UART Bridge Controller") | no | no | yes |

- **The hub says what it can do.** Its report includes `usb` (`otg`, `jtag` or `bridge`), so the SDK knows which features to offer instead of guessing from the board's name. `setHubIdentity()` still stores `room` on every hub; only the name and landing page need OTG.
- **Every hub runs the same firmware**, built per chip family. Features the chip lacks are left out of that build, not switched off at run time.
- **An S2 or S3 hub starts its own USB.** Its firmware is built with USB Mode "USB-OTG (TinyUSB)" and USB CDC On Boot off, so the hub sets its name before USB starts; the published S3 image is built that way. Built with the chip's fixed USB-serial port instead ("Hardware CDC and JTAG"), an S3 hub works but keeps the chip's own name, like a C3.
- **Range and reliability depend on the board and antenna more than the chip** ([What we measured](ARCHITECTURE.md#what-we-measured)): a C3 SuperMini works as a hub, with less margin.

### Tested on every release

Each release of the hub firmware and the JS SDK is checked on one board of each kind:

| Board | Why it's in the set |
|---|---|
| Seeed XIAO ESP32-S3 | the recommended hub: OTG, own name, WebUSB |
| ESP32-C3 SuperMini | the cheapest common board; fixed USB-serial; least radio margin |
| Seeed XIAO ESP32-C6 | fixed USB-serial; the future Zigbee hub |
| An original ESP32 DevKit with a CP2102, and one with a CH340 | USB-to-serial bridges, with other vendor ids |

On each: the firmware checks in `arduino/tests/hub_test.py` with the board as the hub, including a replug on its own power ([arduino/README.md](../arduino/README.md#testing)); then, from the browser, connect, reconnect after a replug and a reload, `setHubIdentity()` (with the name either shown or correctly reported as unsupported), a broadcast reaching a device, and flashing from the browser.

## The four pipes

To a plugin, the hub is four pipes ([Writing a plugin](../js/README.md#the-hubs-pipes)):

| Pipe | What the hub does |
|---|---|
| `espnow` | broadcasts a message to every device in range, or sends it to one MAC and reports the radio's ack; passes every message it hears back up, with the sender and signal strength |
| `serial` | writes a line on its wired UART port, and passes lines it reads back up |
| `http` | makes an HTTP request on the local network and returns the status and body |
| `udp` | sends a UDP packet, or sends one and collects the replies for a while (a multicast scan) |

The network pipes need the hub on Wi-Fi. Without it they answer with `no-lan`, and the radio and serial pipes still work.

## The USB protocol

The browser and the hub exchange lines over USB. Requests go down as plain text, one line each, so you can drive a hub by hand from the Arduino Serial Monitor (115200 baud, newline). Everything coming back is one JSON line per event.

> **Built so far:** `hub status`, `hub room=` (milestone 7), `hub pair` and signing (milestone 9), the `espnow` pipe, and firmware updates: `chunk`, `hub upd` and `hub chunk` (milestone 11). The other pipes, and the hub's USB name and landing page, come with the milestones that need them ([roadmap](../ROADMAP.md)). They're shown below under "later".

```
→ hub id=1 status
→ espnow id=2 * seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200
→ espnow id=3 02:00:00:00:00:01 seq=1043&toName=vault-lock&ack=1&locked=0
→ hub id=4 room=choshu-north

← {"ev":"hub","id":1,"kind":"hub","protocol":2,"firmware":"0.3.0","fwname":"hub",
    "flash":4,"chip":"esp32s3","usb":"jtag","mac":"02:00:00:00:00:0A","channel":1,
    "queue":8,"room":"","name":"","url":"","signed":true,"radio":true,"dropped":0,
    "uptime":81234}
← {"ev":"sent","id":3,"ok":true}
← {"ev":"sent","id":2}
← {"ev":"espnow","from":"02:00:00:00:00:01","rssi":-71,"auth":"ok","message":"ack=1043&name=vault-lock"}

→ hub id=6 name=Scene Machine - Choshu North
← {"ev":"hub","id":6,...,"name":"Scene Machine - Choshu North",...}
→ hub id=9 restart-usb
← {"ev":"hub","id":9,...}            (and it drops off USB, and comes back)

later:
→ udp id=4 192.168.1.40:4003 {"msg":{"cmd":"turn","data":{"value":1}}}
→ http id=5 GET http://192.168.1.50/sm/status
← {"ev":"http","id":5,"status":200,"body":"{...}"}
```

### Requests

- **A request is `<pipe> id=<n> <the rest>`.** The pipe says what it's for: `hub` for the hub itself, `espnow` for the radio. The id is a whole number of up to 12 digits, chosen by the SDK. It's separate from any `seq` in the message, because the hub never reads messages, a confirmed state resends the same `seq` many times, and `got=` messages and the other pipes have no `seq` at all. A request typed by hand may leave the id out; its answer then has none either.
- **`espnow` takes an address and a message.** `*` broadcasts; a MAC (`AA:BB:CC:DD:EE:FF`, either case) sends to one device. Everything after the address's space is the message ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md)), passed on as it is, apart from the signature the hub puts on the end ([Signing](#signing)). It checks only what the radio needs: 1 to 220 bytes (leaving room for the signature), and no control characters.
- **`hub pair <MAC> <public key> [<room>]`** pairs a device in no room: the hub does the key exchange, using the public key from the device's `iam`, and sends the device the room key, locked. The room is the hub's own unless given. Answered like a message to one device, `{"ev":"sent","id":5,"ok":true}`, once the radio has delivered it; the device's `iam` follows. It takes the hub about a quarter of a second.
- **`chunk <MAC> <where> <base64>`** sends one piece of a firmware update to a device: up to 240 bytes of the image, in URL-safe base64, and where in the image it goes ([MESSAGE_FORMAT.md, "Firmware updates"](MESSAGE_FORMAT.md#firmware-updates)). The hub sends it as a raw packet (`0x01`, the place in 4 bytes, then the bytes), unsigned, since the image is checked whole by its own signature; answered like a message to one device. The update's own messages (`upd=...`) go by `espnow`, signed as usual.
- **`hub upd <message>` and `hub chunk <where> <base64>`** update the hub itself, over USB, with the same messages and pieces a device takes over the radio. Each is answered with what a device would say, `{"ev":"upd","id":7,"answer":"upd=have&have=3840"}`: `upd=wait` after the start (the signature is next), `upd=ok&have=0` once the signature checks out, `upd=have&have=N` after each piece, `upd=done` after the last, or `upd=no&why=...`. After `done` the hub restarts on the new firmware, and its first 30 seconds are on probation, as a device's are.
- **`hub` requests are for the hub itself:** `status`; `room=<room>`, `name=<name>` and `url=<url>`, each saved in its flash and answered with the report; `restart-usb`; and `upd` and `chunk` (above). A name and URL take effect at the next `restart-usb`, which answers with the report and then restarts the hub ([The hub's identity](#the-hubs-identity)). Only a hub that starts its own USB takes them; others answer `name=`, `url=` and `restart-usb` with `unsupported`. A name and URL never go over the radio, so they may hold spaces and punctuation: any printable ASCII but `"` and `\`, so every computer shows them the same, up to 60 and 200 characters. A room does go over the radio, to devices being paired, so it follows the rule for names: letters, digits, `.`, `_` and `-`, at most 32.
- **Lines end with a newline.** A carriage return is ignored, and so is a blank line.

### One answer for every request

Every request gets exactly one answer, carrying its id, once it's done:

| Request | Answer |
|---|---|
| a broadcast | `{"ev":"sent","id":2}` after its 5th copy. No `ok`: nothing acks a broadcast. |
| a unicast | `{"ev":"sent","id":3,"ok":true}` once the device's radio acked it, or `"ok":false` if it never did (the radio retries by itself first). |
| `hub status`, `hub room=`, `hub name=`, `hub url=`, `hub restart-usb` | the report (below), with the id |
| `chunk` | as a unicast |
| `hub upd`, `hub chunk` | `{"ev":"upd","id":7,"answer":"..."}` |
| anything that can't be done | `{"ev":"error","id":4,"error":"bad address"}` |

The errors are:
- `unknown pipe`
- `unknown command`
- `bad address`
- `empty message`
- `too long`
- `bad character`
- `no radio`
- `queue full`
- `radio refused`
- `bad room`: a character a room can't have
- `bad key`: `hub pair` with a public key that isn't one
- `bad chunk`: a `chunk` whose place or base64 isn't right, or more than 240 bytes
- `bad update`: a `hub upd` that isn't an update's message
- `bad name`, `bad url`: a character they can't have
- `unsupported`: `name`, `url` and `restart-usb`, on a hub whose USB name is fixed
- `bad id`, answered without an id, since the id is what was wrong

**Why one answer each?** So the SDK always knows how busy the hub is. The hub holds `queue` requests at a time (8 today, and it says so in its report). The SDK counts its unanswered requests and waits while that count is full, so the hub's queue never overflows and nothing is lost on the way. An earlier design had the hub announce `ready` and `queue full`, but by the time the SDK heard "full" it could already have sent more. `queue full` survives only as an error, for a request that broke the rule.

The SDK should also give up waiting for an answer after a few seconds, in case a line was lost on USB, so one lost answer can't block it forever.

### Broadcasts are sent 5 times, taking turns

The hub sends each broadcast 5 times, at the slowest radio rate, for range ([What we measured](ARCHITECTURE.md#what-we-measured)). Devices ignore the copies they've already applied, by their `seq`.

- **Repeats take turns.** When several messages are waiting, their copies interleave: A1 B1 A2 B2 ... So every message's first copy goes out right away, and no message loses its later copies to a newer one (the bug in an earlier hub, where a new message cut off the last one's repeats).
- **8 ms apart, on the air.** Each copy goes out at least 8 ms after the previous copy finished sending, not 8 ms after it was handed to the radio. On a busy channel the radio sometimes waits a few milliseconds for its turn, and counting from the hand-over let two copies go out only 4 ms apart, close enough for one burst of noise to take both.
- **A broadcast's answer** comes after its 5th copy, about 50 ms after the request on a quiet channel.

### Messages from devices

Messages from devices (acks, events, reports) come up as `espnow` events, with the sender's MAC, signal strength (`rssi`, in dBm), and `auth`, how its signature checked out. The message is escaped only as JSON needs: quotes, backslashes and control characters. Answering an event (`got=`) is the SDK's job, not the hub's, so the hub stays thin.

### Signing

Every hub has a **room key**, 32 random bytes made the first time it starts and kept in its flash ([SECURITY.md](SECURITY.md#the-room-key)); its report says `"signed":true`.

- **Going out,** the hub signs every message: `&sig=` and an 8-character tag on the end of a state, and `&ctr=<n>&sig=...` on anything else, `ctr` being the hub's own counter, kept ahead in flash so it never goes back ([MESSAGE_FORMAT.md, "Signed messages"](MESSAGE_FORMAT.md#signed-messages)). Devices in no room ignore it; paired devices require it.
- **Coming in,** the hub checks a signed message with the room key, takes its counter and signature off, and says how it went in `auth`:

  | `auth` | Meaning |
  |---|---|
  | `ok` | signed with the room key, and newer than the last from that device |
  | `old` | signed right, but not newer: a copy played back |
  | `bad` | the wrong signature: not from this room |
  | `none` | not signed: a device in no room, or older firmware |

  The hub keeps the last counter from each of up to 32 devices in memory, and for events in flash too, so a recorded event played back after the hub restarts is still `old`.
- **A device paired again** starts from wherever its counter is: `hub pair` forgets the last one heard from it.

The radio hands over each packet at any moment, on its own task, so the hub copies it into a small ring of 16 slots and writes it out from its main loop. If the ring overflows, the oldest packet is dropped and counted in the report's `dropped`.

### The report

The hub describes itself in one `hub` event:

| Field | Example | Meaning |
|---|---|---|
| `kind` | `hub` | always `hub` |
| `protocol` | `2` | this protocol's version; it changes only when an older SDK couldn't talk to the hub (2: signing and `hub pair`) |
| `firmware` | `0.3.0` | the hub firmware's version |
| `fwname` | `hub` | its firmware's name, for updates ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#firmware-updates)) |
| `flash` | `4` | its flash, in MB |
| `chip` | `esp32s3` | the chip family: `esp32s3`, `esp32c3`, `esp32c6`, `esp32`, ... |
| `usb` | `jtag` | how it reaches USB: `otg`, `jtag` or `bridge` ([Hub boards](#hub-boards)) |
| `mac` | `02:00:00:00:00:0A` | its radio's MAC; devices store it when paired |
| `channel` | `1` | its radio channel, fixed at 1 until the hub joins a venue's Wi-Fi, which decides it ([roadmap](../ROADMAP.md), milestone 12) |
| `queue` | `8` | how many requests it holds at a time: the SDK's limit for unanswered requests |
| `room` | `choshu-north` | the room it belongs to, set by the page (`hub room=`), or `""` |
| `name` | `Scene Machine - Choshu North` | its USB name, set by the page (`hub name=`), or `""` for the default, "Scene Machine hub"; always `""` on a hub whose name is fixed |
| `url` | `https://scenemachine.app/` | its WebUSB landing page (`hub url=`), or `""` for none |
| `signed` | `true` | it signs what it sends and checks what it hears ([Signing](#signing)) |
| `radio` | `true` | whether the radio started |
| `dropped` | `0` | packets heard but dropped because the ring was full |
| `uptime` | `81234` | milliseconds since the hub started; if it goes down, the hub restarted |

A new `name` or `url` shows in the report at once, and on USB after the next `restart-usb`.

**When it's sent:** when the hub starts; in answer to `hub status`; and, on chips with a built-in USB port (S3, C3, C6), when it sees a computer plug in.

**A hub on its own power.** Some hubs run from USB power. Others run from a separate supply, with USB plugged in only to control them. A hub with its own power doesn't restart when the computer plugs in, so its start-up report goes to nobody, and a hub with a USB-to-serial chip can't even tell a computer arrived. So **the SDK always sends `hub status` when it connects**, and treats unasked reports as a bonus.

While nobody is on USB, the hub keeps running: the radio carries on, writes to USB never block, and what it would have written is dropped. When the computer comes back, the first line it reads may be cut short, and should be skipped.

### Notes for the USB link

- **DTR and RTS restart ESP32 boards.** The flashing tools restart a board by setting RTS on and DTR off. A program that opens the port with both on and leaves them alone is safe: Chrome's `open()` restarted none of our boards ([What WebSerial actually does](#what-webserial-actually-does)). Switching them off one at a time passes through "RTS on, DTR off", and the hub restarts. The SDK never changes them.
- **The esp32 core's driver for the built-in USB port** (S3, C3 and C6, core 3.3) can hold back the last line written after the port reopens, until something else is written. The hub nudges the port every 5 ms to work around it.
- **The hub talks at 115200 baud.** Boards with a built-in USB port ignore the baud rate; boards with a USB-to-serial chip need it to match.

## The USB link

The SDK reaches the hub over WebSerial or WebUSB, behind one internal interface (`open`, `close`, `writeLine`, and line, connect and disconnect callbacks). It asks the browser what it has and picks; the page never chooses.

**Which, where.** Checked by feature detection (`'serial' in navigator`, `'usb' in navigator`), never by browser name:

| The browser has | The SDK uses | Why |
|---|---|---|
| WebUSB only (Chrome on Android, as far as we know) | WebUSB | The only way in. |
| Both (Chrome or Edge on a Mac, Windows, ChromeOS or Linux) | WebUSB if the hub firmware has our vendor interface, else WebSerial | WebUSB's chooser shows just "Scene Machine"; WebSerial's adds the port name. A hub without the vendor interface (any hub but an S2 or S3, [Hub boards](#hub-boards)) works only over WebSerial. |
| WebSerial only | WebSerial | |
| Neither (iPhone, iPad, Safari, Firefox) | nothing: `connect()` rejects with `no-usb` | `SceneMachine.support()` lets the page say so up front. |

The rule lives in one function (`UsbLink.choose()`), so it can change as real devices are tested, with no change to the API.

**One chooser, never two** (milestone 13, with WebUSB). On a browser with both APIs, `connect()` opens the WebUSB chooser filtered to hubs with our vendor interface. If the user cancels and WebSerial exists, the next `connect()` opens the WebSerial chooser.

**The rest:**

- **Chooser filters:** one list, covering every kind of hub: Espressif's vendor id `0x303A` (S3, C3, C6), and the USB-to-serial chips on original ESP32 boards (Silicon Labs `0x10C4`, WCH `0x1A86`, FTDI `0x0403`). Later, our own product id for S3 hubs. For WebUSB, the vendor interface's class. The filter only narrows the list: the SDK confirms it's a hub from the hub's own `hub status` reply, and closes anything that doesn't answer like one.
- **Reconnect** (WebSerial, milestone 4): when the page starts, and when a port is plugged in, the SDK opens each port this browser already has permission for and asks `hub status`. It keeps the first one that answers like a hub and closes the rest. Why open them all? WebSerial can't tell boards apart before opening them: every C3, C6 and S3 on its built-in port reports the same vendor and product ids, and there's no serial number. And the browser may remember boards that aren't hubs at all, like a candle you flashed, or a board on the desk being charged. A plug-in event while a hub is already open is ignored. (WebUSB, in milestone 13, will add its own devices to the same search.)
- **Reading:** `decoder.decode(value, { stream: true })`, split on `\n`, drop a trailing `\r`, and keep the unfinished tail for the next chunk.
- **Ignore everything before the first answer.** After opening, every line that arrives before the hub's answer to the SDK's own `hub status` is old news (below), and is dropped.
- **Teardown** on disconnect or error: cancel the reader, release both stream locks, close the port. Then fire `hub-changed` with `connected: false` and wait for a replug.

### What WebSerial actually does

Found by trying it (Chrome 157 on macOS, 2026-11-27, with the diagnostic page `js/tests/manual/serial-probe.html`), and copied by the SDK's fake (`js/tests/fakes/FakeSerial.mjs`), so the unit tests test the real thing:

| What happens | What WebSerial does | What the SDK does |
|---|---|---|
| The chooser is closed without a pick | `requestPort()` rejects: `NotFoundError: Failed to execute 'requestPort' on 'Serial': No port selected by the user.` | `connect()` rejects with `cancelled` |
| The port is open in another tab | `open()` rejects at once: `NetworkError: Failed to execute 'open' on 'SerialPort': Failed to open serial port.` | `busy`, and tries again every 3 s |
| That other tab is closed | the port frees up about 5 s later | the busy retry picks it up |
| That other tab is reloaded | the port is free at once | |
| The port is open in another program (on a Mac) | `open()` succeeds anyway, and the two programs steal each other's bytes | can't be seen directly; answers go missing, which the SDK reports |
| The hub is unplugged while open | `read()` rejects: `NetworkError: The device has been lost.`; a `disconnect` event fires; `port.connected` turns false | `lost` |
| A remembered port's board is unplugged | `getPorts()` leaves it out until it's plugged back in; the permission stays | |
| It's plugged back in | a `connect` event with a **new** `SerialPort` object. The old one is dead for good: opening it fails with the same `Failed to open serial port.` as a busy port | uses the new port; a failed `open()` on a port whose `connected` is false is a dead object, not `busy` |
| A port is opened | no board restarted: not the S3, C3 or C6 on their built-in ports, nor an original ESP32 on a CH340. Chrome leaves DTR and RTS alone. | never calls `setSignals()` |
| A port is opened on a board with a built-in USB port | lines the hub wrote while nobody listened come out first: messages heard minutes ago, and its start-up report, the first one often cut short | ignores everything before its own `hub status` answer |
| The same, on a USB-to-serial chip | nothing old: the chip drops what nobody reads | |
| `getInfo()` | only `usbVendorId` and `usbProductId`; the four built-in-port boards were identical | asks each board what it is |
| A non-hub board (the Listener) is asked `hub status` | it answers `{"ev":"error","error":"unknown command"}`, ending its line with `\r\n` | not a hub: closed |
| The first `requestPort()` on a Mac | macOS may ask whether the app may use Bluetooth (WebSerial also lists Bluetooth serial ports); the chooser can fail until it's answered | nothing; a page's help can mention it |

People can see and remove a page's remembered ports in Chrome's site information (the icon left of the address), under each "Serial port".

## A name of its own on USB

Out of the box, an ESP32-S3 shows up in the browser's chooser as "USB JTAG/serial debug unit". That name is fixed in the chip's built-in USB peripheral. The S3 also has a full USB-OTG controller, and when the firmware runs the TinyUSB stack on it, the firmware writes its own descriptors:

```cpp
#include "USB.h"
USBCDC USBSerial;

void setup() {
  USB.VID(0x303A);                       // keep Espressif's vendor id
  USB.PID(0x81A0);                       // placeholder until a real one is assigned
  USB.productName("Scene Machine");
  USB.manufacturerName("Rabbit Hole Recreation Services, Limited");
  USB.webUSB(true);
  USB.webUSBURL("https://scenemachine.app/");
  USBSerial.begin(115200);
  USBSerial.setTxTimeoutMs(0);           // don't block when no one is listening
  USB.begin();                           // descriptors are frozen from here
}
```

Build with **USB Mode: USB-OTG (TinyUSB)** and **USB CDC On Boot: Disabled** (otherwise the core starts USB before `setup()` and the names are ignored).

Tested on a XIAO ESP32-S3 with Chrome on macOS:

- The WebSerial chooser shows "Scene Machine (cu.usbmodem...)". Chrome always adds the operating system's port name.
- The WebUSB chooser shows just "Scene Machine".
- Plugging the hub in brings up Chrome's notification: "Scene Machine detected. Go to scenemachine.app to connect."
- The name can come from flash storage, so each device can have its own.

**Trade-offs of OTG mode:**

- The device drops off USB and comes back on every reset, so the SDK must handle disconnect and reconnect.
- A crash before `USB.begin()` means no USB at all; recovery is "hold BOOT while plugging in".
- Early boot logs don't reach the computer.
- Windows caches device names.

**WebUSB needs one more piece:** on macOS and Windows the operating system claims the serial interface, so WebUSB can list the hub but not open it. The hub firmware needs a second, vendor-specific interface carrying the same lines, plus the Microsoft descriptor so Windows binds it without a driver ([roadmap](../ROADMAP.md), milestone 13).

Only S2 and S3 chips have a USB-OTG controller. Other hubs keep their fixed USB name and can't offer WebUSB, and that's fine: they work over WebSerial with everything else ([Hub boards](#hub-boards)).

## The hub's identity

Because the name comes from flash, setup can **name the hub after its room**. The hub stores three things: `room` on every hub, and the name and landing page on a hub that starts its own USB (an S2 or S3; [Hub boards](#hub-boards)).

| | Example | Used for |
|---|---|---|
| `name` | `Scene Machine - Choshu North` | its USB product name: what the choosers and Chrome's plug-in notification show |
| `room` | `choshu-north` | which room it belongs to, checked by the SDK on every connect |
| `url` | `https://scenemachine.app/r/choshu-north` | its WebUSB landing page, where the plug-in notification goes |

What that gives a room:

- **The right hub, by name.** The WebSerial chooser shows "Scene Machine - Choshu North (cu.usbmodem...)", the WebUSB chooser just "Scene Machine - Choshu North". A desk with several hubs on it sorts itself out.
- **Plugging in opens the room.** Chrome's notification reads "Scene Machine - Choshu North detected", and clicking it opens that room's page, not a home page.
- **A guard against the wrong hub.** If Gaming Room's hub is plugged in where Choshu North is expected, the SDK knows before anything is sent ([JS SDK](../js/README.md#the-hubs-identity)).
- **Devices know whose they are.** A device paired through the hub keeps its room's name (and is told the new one if it changes), so another room's setup page can say "This belongs to choshu-north", and a replacement hub given the same room can take back all its devices at once ([ARCHITECTURE.md](ARCHITECTURE.md#hub-pairing-and-updates), decision 12).

How it's set, from the page (`sm.setHubIdentity()`):

1. The SDK sends `hub room=...`, then `hub name=...` and `hub url=...` if they differ from the hub's report. The hub saves them.
2. If the name or URL changed, the SDK sends `hub restart-usb`. The hub answers, then restarts: the Arduino core can't restart TinyUSB with new names, so the whole hub does, in about a second. It drops off USB and comes back under its new name. The room's devices keep the looks they were showing.
3. The SDK reconnects by itself, and `setHubIdentity()` resolves once it has. Chrome's permission follows the hub's vendor id, product id and serial number (its MAC), not its name, so nothing has to be granted again.

The page passes the whole name; the SDK adds no prefix of its own, so other projects can name their hubs as they like.

**Limits:**

- **The name and landing page need an S2 or S3 hub.** Other hubs store `room` but report `name` and `url` as unsupported, and `setHubIdentity()` resolves saying so (`hub.usb` is not `otg`), so the page can explain why the chooser still shows the chip's own name. The room check works on every hub, because the SDK reads it from the hub's report, not from USB.
- **Length and characters:** USB allows up to 126 characters in a name; the SDK refuses names over 60 and URLs over 200, to leave room for the operating system's own additions, and anything but printable ASCII without `"` and `\`. A page naming a hub after a room with accents in its name drops them first.
- **Flashing a hub that starts its own USB.** A bare board takes its first flash from the browser as any other does. After that, the hub's own updates go over USB through the hub (`sm.updateFirmware()`), and need nothing more. Flashing it from the browser again needs its BOOT button held while it's plugged in: while the firmware runs, the chip's flashing port isn't on USB. A hub that was flashed with the fixed USB-serial port before comes back as a new USB device after its first OTG firmware, so the browser asks for it once more.
- **Windows caches device names**, so it may show the old name until the hub is removed in Device Manager. macOS reads the new name at once. (Not yet tested on Windows.)
- All three stay in flash through a power cut and a reflash, as a device's pairing does.

## Devices on the hub

> **Design only.** Not on the roadmap yet.

Often the hub sits right where something needs driving: a candle on the desk beside the laptop, a lock by the door the hub is taped to. So a hub sketch could also be one or more devices, with no second board:

```cpp
#include <SceneMachine.h>

SceneMachineHub hub;
SceneMachineDevice candle;     // devices that live on the hub itself
SceneMachineDevice door;
SceneMachineLeds leds;

const int DOOR_PIN = 5;


void setup() {
  candle.setName("lobby-candle");
  candle.setType("led");
  candle.setTags("candle");
  leds.setPin(4);
  leds.setPixels(3);

  door.setName("lobby-door");
  door.setType("relay");
  pinMode(DOOR_PIN, OUTPUT);

  hub.add(candle);             // before begin(): the hub carries their
  hub.add(door);               // messages, so they never start a radio
  hub.begin();
}


void loop() {
  hub.loop();

  if (candle.newState()) {
    leds.setState(candle);
  }
  leds.draw();

  if (door.newState()) {
    digitalWrite(DOOR_PIN, door["locked"] ? HIGH : LOW);
  }
}
```

Hub.ino stays as it is: a hub that hosts nothing.

**How it would work:**

- **A device handed to the hub doesn't start its own radio or Serial.** `hub.add(candle)` takes the place of `candle.begin()`. The hub gives it messages directly, and takes its answers (acks, reports, events) back.
- **Each one gets a made-up MAC,** locally administered, from the hub's own MAC and a number (like `06:xx:xx:xx:xx:01`). The page already knows devices by MAC, so it can't tell a device on the hub from one across the room: its answers arrive as ordinary `espnow` lines from that address, and a request sent to that address (a `got=`, a confirm) stays on the hub, never going out on the air.
- **Broadcasts are handed over once.** A radio doesn't hear its own broadcasts, so for each `espnow *` request the hub gives the message to its devices as it sends the first of the 5 repeats. They filter by name, type and tags like any device.
- **The hub still never reads messages.** Its devices are only more listeners; they do the reading.

Why it's worth having: no SDK or page changes, and no change to the message format. The work is in the library: a "carried by the hub" mode in `SceneMachineDevice`, and the hub's list of devices, their MACs, and the hand-over.

**Catches:**

- **Long LED strips share the hub's time.** Sending costs the loop almost nothing (the RMT sends in the background), but working out each frame's colors does: for 1000 pixels, about 1 ms for `solid`, 3 to 4 ms for `flame`, and up to 12 ms mid-fade over three layers on a C6. That's enough to delay the hub's 8 ms repeats now and then. Fine for a candle; a long strip on a hub wants the effects made cheaper first (arduino/README.md, "Open questions").
- **Serial belongs to the hub.** Its USB port speaks the hub protocol, so devices on the hub stay quiet there: no `# New state` notes, no typed messages.
- **A few at most.** Each device carries its own send queue and buffers, so perhaps 4 to a hub (`SM_HUB_MAX_DEVICES`).
- **Pairing and updates.** A device on the hub is already paired with it, which is simpler. A firmware update for it is an update of the hub.

## Open questions

- **The vendor interface** for WebUSB, and the Windows descriptor, have to exist before WebUSB is usable anywhere but in the chooser list. Until then every desktop uses WebSerial.
- **Android:** confirm that Chrome on Android has WebUSB and not WebSerial, and that the hub opens there (USB-C OTG, with the phone powering the hub).
- **One chooser on desktops** with both APIs: the cancel-then-WebSerial fallback, or remembering per browser.
- **iPhone and iPad.** To investigate and test ourselves. Our understanding today:
  - Every iOS browser, Chrome included, is built on Apple's WebKit, which has neither WebUSB nor WebSerial. The EU now allows other browser engines on iOS, but we don't know of one shipping with USB access.
  - Some App Store browsers add Web Bluetooth (Bluefy, for one). Since S3 and C3 hubs also have Bluetooth LE, a Bluetooth link to the hub could be a way in for iPhones and iPads, carrying the same lines as USB.
  - The other route is a native app: iPadOS lets apps include USB drivers on some iPads.

  To check: Chrome, Safari and any USB- or Bluetooth-capable browsers on a current iPhone and iPad; then whether a Bluetooth link is worth adding to the SDK as a third transport, beside WebSerial and WebUSB.
- **Clone boards:** USB-to-serial chips beyond CP210x, CH340/CH9102 and FTDI, and whether each needs a driver on Windows or macOS.
- **A real USB product id** from Espressif's free program, so the chooser lists only Scene Machine hubs.
- **The landing URL's shape** for scenemachine.app (`/r/{room}`, or a link that also signs the operator in), and whether Chrome on Android shows the notification at all.
- **Windows and the rename:** how stale the cached name gets, and whether a fresh USB serial number per rename is worth it (it would cost the browser's remembered permission).
- **A Chrome crash, seen once.** Chrome 158 on macOS quit (an internal check failed on its I/O thread, with its USB plug-in watcher running) when the example page was reloaded just after its hub was unplugged, at the end of a session of heavy plugging and unplugging: a USB hub with four boards pulled at once, boards plugged back one by one, `disconnect()` and `connect()`. Two careful repeats didn't crash. A web page shouldn't be able to crash the browser, so this is Chrome's bug; if it happens again, the crash dump Chrome keeps is worth sending to the Chrome team, and the steps worth narrowing down in case the SDK can avoid them.
- **The ESP-NOW channel when the hub is on Wi-Fi** ([ARCHITECTURE.md](ARCHITECTURE.md#open-questions)).
