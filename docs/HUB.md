# The hub

> **Design: not built yet.** See the [roadmap](../ROADMAP.md).

The hub is a small ESP32 board on the browser's USB. It's how a web page reaches everything in the room: our devices by ESP-NOW radio, wired devices by serial, and other brands' devices on the local network. It stays thin: the page decides what to send, and the hub just carries it ([ARCHITECTURE.md](ARCHITECTURE.md), decisions 6 and 7).

Its firmware will be an example sketch in the [Arduino library](../arduino/README.md) (`arduino/examples/Hub/`), so anyone can build and flash their own. Recommended board: a Seeed XIAO ESP32-S3 with an external antenna, held upright ([ARCHITECTURE.md, "Hardware"](ARCHITECTURE.md#hardware)).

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
→ espnow * seq=1042&to=tag:odd&c=ff3300&e=flame&f=200
→ espnow 02:00:00:00:00:01 seq=1043&to=name:vault-lock&ack=1&locked=0
→ udp 192.168.1.40:4003 {"msg":{"cmd":"turn","data":{"value":1}}}
→ http id=7 GET http://192.168.1.50/sm/status
→ hub status

← {"ev":"espnow","from":"02:00:00:00:00:01","rssi":-71,"line":"ack=1043&name=vault-lock"}
← {"ev":"http","id":7,"status":200,"body":"{...}"}
← {"ev":"hub","kind":"hub","board":"xiao-s3","firmware":"1.5.0","channel":6}
```

- `*` means broadcast. The line after the address is passed on untouched: the hub never parses device lines.
- The hub sends each broadcast 5 times, 8 ms apart, and never lets a new line cut off an earlier one's repeats (a bug in an earlier version).
- It reports `ready` and `queue full`, so the SDK paces its writes on what the hub can actually take.

## The USB link

The SDK reaches the hub over WebSerial or WebUSB, behind one internal interface (`open`, `close`, `writeLine`, and line, connect and disconnect callbacks). It asks the browser what it has and picks; the page never chooses.

**Which, where.** Checked by feature detection (`'serial' in navigator`, `'usb' in navigator`), never by browser name:

| The browser has | The SDK uses | Why |
|---|---|---|
| WebUSB only (Chrome on Android, as far as we know) | WebUSB | The only way in. |
| Both (Chrome or Edge on a Mac, Windows, ChromeOS or Linux) | WebUSB if the hub firmware has our vendor interface, else WebSerial | WebUSB's chooser shows just "Scene Machine"; WebSerial's adds the port name. A hub without the vendor interface (any C3 board, which has no USB-OTG) works only over WebSerial. |
| WebSerial only | WebSerial | |
| Neither (iPhone, iPad, Safari, Firefox) | nothing: `connect()` rejects with `no-usb` | `SceneMachine.support()` lets the page say so up front. |

The rule lives in one function (`UsbLink.choose()`), so it can change as real devices are tested, with no change to the API.

**One chooser, never two.** On a browser with both APIs, `connect()` opens the WebUSB chooser filtered to hubs with our vendor interface. If the user cancels and WebSerial exists, the next `connect()` opens the WebSerial chooser.

**The rest:**

- **Chooser filters:** Espressif's USB vendor id `0x303A`, later our own product id, and for WebUSB the vendor interface's class.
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
  USB.manufacturerName("Rabbit Hole");
  USB.webUSB(true);
  USB.webUSBURL("https://scenemachine.app/");
  USBSerial.begin(115200);
  USBSerial.setTxTimeoutMs(0);           // don't block when no one is listening
  USB.begin();                           // descriptors are frozen from here
}
```

Build with **USB Mode: USB-OTG (TinyUSB)** and **USB CDC On Boot: Disabled** (otherwise the core starts USB before `setup()` and the names are ignored).

Tested on a XIAO ESP32-S3 with Chrome on macOS:

- The WebSerial chooser shows "Scene Machine (cu.usbmodem…)". Chrome always adds the operating system's port name.
- The WebUSB chooser shows just "Scene Machine".
- Plugging the hub in brings up Chrome's notification: "Scene Machine detected. Go to scenemachine.app to connect."
- The name can come from flash storage, so each device can have its own.

**Trade-offs of OTG mode:**

- The device drops off USB and comes back on every reset, so the SDK must handle disconnect and reconnect.
- A crash before `USB.begin()` means no USB at all; recovery is "hold BOOT while plugging in".
- Early boot logs don't reach the computer.
- Windows caches device names.

**WebUSB needs one more piece:** on macOS and Windows the operating system claims the serial interface, so WebUSB can list the hub but not open it. The hub firmware needs a second, vendor-specific interface carrying the same lines, plus the Microsoft descriptor so Windows binds it without a driver ([roadmap](../ROADMAP.md), milestone 9).

C3 boards have no USB-OTG controller, so their name can't change and they can't offer WebUSB. Hubs should be S3s.

## Open questions

- **The vendor interface** for WebUSB, and the Windows descriptor, have to exist before WebUSB is usable anywhere but in the chooser list. Until then every desktop uses WebSerial.
- **Android:** confirm that Chrome on Android has WebUSB and not WebSerial, and that the hub opens there (USB-C OTG, with the phone powering the hub).
- **One chooser on desktops** with both APIs: the cancel-then-WebSerial fallback, or remembering per browser.
- **A real USB product id** from Espressif's free program, so the chooser lists only Scene Machine hubs.
- **The protocol's framing:** the draft above, or something tighter.
- **The ESP-NOW channel when the hub is on Wi-Fi** ([ARCHITECTURE.md](ARCHITECTURE.md#open-questions)).
