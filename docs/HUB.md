# The hub

> **Design: not built yet.** See the [roadmap](../ROADMAP.md).

The hub is a small ESP32 board on the browser's USB. It's how a web page reaches everything in the room: our devices by ESP-NOW radio, wired devices by serial, and other brands' devices on the local network. It stays thin: the page decides what to send, and the hub just carries it ([ARCHITECTURE.md](ARCHITECTURE.md), decisions 6 and 7).

Its firmware will be an example sketch in the [Arduino library](../arduino/README.md) (`arduino/examples/Hub/`), so anyone can build and flash their own. We recommend a Seeed XIAO ESP32-S3 with an external antenna, held upright ([ARCHITECTURE.md, "Hardware"](ARCHITECTURE.md#hardware)), but any ESP32 board can be a hub. The software adapts to what the board can do (below).

## Hub boards

Every ESP32 has the radio a hub needs. What differs is how it connects to USB, and that decides which extras it gets:

| Board family | Connects to USB through | Chooser shows | Own name (`setHubIdentity`) | WebUSB | Room check |
|---|---|---|---|---|---|
| **ESP32-S3** (XIAO S3, recommended), ESP32-S2 | its own USB-OTG controller | "Scene Machine - Choshu North" | yes | yes, with the vendor interface | yes |
| **ESP32-C3, ESP32-C6, ESP32-H2** (XIAO C3/C6, C3 SuperMini) | the chip's fixed USB-serial port | "USB JTAG/serial debug unit" | no | no | yes |
| **The original ESP32** (DevKit boards and many clones) | a separate USB-to-serial chip: CP210x, CH340/CH9102 or FTDI | the chip maker's name ("CP2102 USB to UART Bridge Controller") | no | no | yes |

- **The hub says what it can do.** Its report includes `usb` (`otg`, `jtag` or `bridge`), so the SDK knows which features to offer instead of guessing from the board's name. `setHubIdentity()` still stores `room` on every hub; only the name and landing page need OTG.
- **Every hub runs the same firmware**, built per chip family. Features the chip lacks are left out of that build, not switched off at run time.
- **Range and reliability depend on the board and antenna more than the chip** ([What we measured](ARCHITECTURE.md#what-we-measured)): a C3 SuperMini works as a hub, with less margin.

### Tested on every release

Each release of the hub firmware and the JS SDK is checked on one board of each kind:

| Board | Why it's in the set |
|---|---|
| Seeed XIAO ESP32-S3 | the recommended hub: OTG, own name, WebUSB |
| ESP32-C3 SuperMini | the cheapest common board; fixed USB-serial; least radio margin |
| Seeed XIAO ESP32-C6 | fixed USB-serial; the future Zigbee hub |
| An original ESP32 DevKit with a CP2102, and one with a CH340 | USB-to-serial bridges, with other vendor ids |

On each: connect, reconnect after a replug and a reload, `setHubIdentity()` (with the name either shown or correctly reported as unsupported), a broadcast reaching a device, and flashing from the browser.

## The four pipes

To a plugin, the hub is four pipes ([Writing a plugin](../js/README.md#the-hubs-pipes)):

| Pipe | What the hub does |
|---|---|
| `espnow` | broadcasts a line to every device in range, or sends it to one MAC and reports the radio's ack; passes every line it hears back up, with the sender and signal strength |
| `serial` | writes a line on its wired UART port, and passes lines it reads back up |
| `http` | makes an HTTP request on the local network and returns the status and body |
| `udp` | sends a UDP packet, or sends one and collects the replies for a while (a multicast scan) |

The network pipes need the hub on Wi-Fi. Without it they answer with `no-lan`, and the radio and serial pipes still work.

## The USB protocol (draft)

The browser and the hub exchange lines over USB. One line per request goes out, prefixed by its pipe; one JSON line per event comes back. Requests that expect an answer carry an `id`.

```
→ espnow * seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200
→ espnow 02:00:00:00:00:01 seq=1043&toName=vault-lock&ack=1&locked=0
→ udp 192.168.1.40:4003 {"msg":{"cmd":"turn","data":{"value":1}}}
→ http id=7 GET http://192.168.1.50/sm/status
→ hub status
→ hub name=Scene Machine - Choshu North
→ hub room=choshu-north
→ hub url=https://scenemachine.app/r/choshu-north
→ hub restart-usb

← {"ev":"espnow","from":"02:00:00:00:00:01","rssi":-71,"line":"ack=1043&name=vault-lock"}
← {"ev":"http","id":7,"status":200,"body":"{...}"}
← {"ev":"hub","kind":"hub","board":"xiao-s3","usb":"otg","firmware":"1.5.0","channel":6,
    "name":"Scene Machine - Choshu North","room":"choshu-north","url":"https://scenemachine.app/r/choshu-north"}
```

- `hub` lines are for the hub itself. `name`, `room` and `url` are saved in its flash and take effect at the next `restart-usb` ([The hub's identity](#the-hubs-identity)). Unlike device lines, their values may hold spaces and any Unicode (sent as UTF-8), because they never go over the radio.
- `*` means broadcast. The line after the address is passed on untouched: the hub never parses device lines.
- Lines from devices (acks, events, reports) come up the same way, untouched, with the sender's MAC and signal strength. Answering an event (`got=`) is the SDK's job, not the hub's, so the hub stays thin.
- The hub sends each broadcast 5 times, 8 ms apart, and never lets a new line cut off an earlier one's repeats (a bug in an earlier version).
- It reports `ready` and `queue full`, so the SDK paces its writes on what the hub can actually take.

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

**One chooser, never two.** On a browser with both APIs, `connect()` opens the WebUSB chooser filtered to hubs with our vendor interface. If the user cancels and WebSerial exists, the next `connect()` opens the WebSerial chooser.

**The rest:**

- **Chooser filters:** one list, covering every kind of hub: Espressif's vendor id `0x303A` (S3, C3, C6), and the USB-to-serial chips on original ESP32 boards (Silicon Labs `0x10C4`, WCH `0x1A86`, FTDI `0x0403`). Later, our own product id for S3 hubs. For WebUSB, the vendor interface's class. The filter only narrows the list: the SDK confirms it's a hub from the hub's own `hub status` reply, and closes anything that doesn't answer like one.
- **Reconnect:** on start and on plug-in, check both `navigator.usb.getDevices()` and `navigator.serial.getPorts()` for a hub this browser already has permission for. Match by vendor, product and serial number (`getInfo()` on WebSerial), never `ports[0]`. A hub seen on both APIs is one hub, matched by serial number, and opened once. Ignore a plug-in event while a hub is already open.
- **Reading:** `decoder.decode(value, { stream: true })`, split on `\n`, and keep the unfinished tail for the next chunk.
- **Teardown** on disconnect or error: cancel the reader, release both stream locks, close the port. Then fire `hub-changed` with `connected: false` and wait for a replug.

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

**WebUSB needs one more piece:** on macOS and Windows the operating system claims the serial interface, so WebUSB can list the hub but not open it. The hub firmware needs a second, vendor-specific interface carrying the same lines, plus the Microsoft descriptor so Windows binds it without a driver ([roadmap](../ROADMAP.md), milestone 9).

Only S2 and S3 chips have a USB-OTG controller. Other hubs keep their fixed USB name and can't offer WebUSB, and that's fine: they work over WebSerial with everything else ([Hub boards](#hub-boards)).

## The hub's identity

Because the name comes from flash, setup can **name the hub after its room**. The hub stores three things:

| | Example | Used for |
|---|---|---|
| `name` | `Scene Machine - Choshu North` | its USB product name: what the choosers and Chrome's plug-in notification show |
| `room` | `choshu-north` | which room it belongs to, checked by the SDK on every connect |
| `url` | `https://scenemachine.app/r/choshu-north` | its WebUSB landing page, where the plug-in notification goes |

What that gives a room:

- **The right hub, by name.** The WebSerial chooser shows "Scene Machine - Choshu North (cu.usbmodem...)", the WebUSB chooser just "Scene Machine - Choshu North". A desk with several hubs on it sorts itself out.
- **Plugging in opens the room.** Chrome's notification reads "Scene Machine - Choshu North detected", and clicking it opens that room's page, not a home page.
- **A guard against the wrong hub.** If Gaming Room's hub is plugged in where Choshu North is expected, the SDK knows before anything is sent ([JS SDK](../js/README.md#the-hubs-identity)).

How it's set, from the page (`sm.setHubIdentity()`):

1. The SDK sends `hub name=...`, `hub room=...` and `hub url=...`. The hub saves them.
2. The SDK sends `hub restart-usb`. The hub restarts its USB with the new descriptors, so it drops off and comes back (the room's devices don't notice: the radio keeps running).
3. The SDK reconnects by itself and checks the hub's report. Chrome's permission follows the hub's serial number, not its name, so nothing has to be granted again.

The page passes the whole name; the SDK adds no prefix of its own, so other projects can name their hubs as they like.

**Limits:**

- **The name and landing page need an S2 or S3 hub.** Other hubs store `room` but report `name` and `url` as unsupported, and `setHubIdentity()` resolves saying so (`hub.usb` is not `otg`), so the page can explain why the chooser still shows the chip's own name. The room check works on every hub, because the SDK reads it from the hub's report, not from USB.
- **Length:** USB allows up to 126 characters in a name; the SDK refuses names over 60 and URLs over 200, to leave room for the operating system's own additions.
- **Windows caches device names**, so it may show the old name until the hub is removed in Device Manager. macOS reads the new name at once. (Not yet tested on Windows.)
- A reset (holding the button at power-up, or a reflash) clears all three, as it clears pairing.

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
- **The protocol's framing:** the draft above, or something tighter.
- **The ESP-NOW channel when the hub is on Wi-Fi** ([ARCHITECTURE.md](ARCHITECTURE.md#open-questions)).
