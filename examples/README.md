# Examples

> **Partly built.** `01-connect/`, `02-hello-device/`, `03-hello-leds/` and `04-room-setup/` work; the rest are planned. See the [roadmap](../ROADMAP.md).

Small, single web pages, each showing one piece of the SDK working with real hardware. Each is one folder with an `index.html`, importing the SDK straight from [`../../js/`](../js/README.md), so it always runs the current code. They share one stylesheet, [`assets/css/scenemachine.css`](../assets/css/scenemachine.css), so they look alike.

The examples:

| Example | Shows |
|---|---|
| [`01-connect/`](01-connect/) | connecting to a hub, and what happens when it's unplugged, reloaded, or open in another tab (built) |
| [`02-hello-device/`](02-hello-device/) | the smallest device: a page lights a board's own LED, and sees its BOOT button held down, live; with the [HelloDevice](../arduino/examples/HelloDevice/HelloDevice.ino) sketch (built) |
| [`03-hello-leds/`](03-hello-leds/) | effects (flame, throb, fades) on a real LED strip and a simulated one, together; with the [HelloLeds](../arduino/examples/HelloLeds/HelloLeds.ino) sketch, or no hardware at all (built) |
| [`04-room-setup/`](04-room-setup/) | finding devices, making one blink, claiming it for the room, naming it, and setting a strip's length and the rest, with no rebuild; a plain page with every setting (built) |
| `05-set/` | color and effect controls for every device in range |
| `06-spooky-flash/` | a timed animation that returns the room to its resting look |
| `07-lock/` | a confirmed state, and what to do when a device doesn't answer |
| `08-firmware/` | checking for new firmware and installing it |

## Running them

They need a web server, because browsers only allow USB on secure pages: `https://` or `http://localhost`. Any static server works, from the repository's root:

```sh
python3 -m http.server 8000
# then open http://localhost:8000/examples/01-connect/
```

They will also run live on [scenemachine.org](https://scenemachine.org), each beside its source and a guide.

You'll need Chrome or Edge on a laptop, desktop or Chromebook, and a hub on USB ([flashing one](../arduino/README.md#building-the-hub)). Android joins with WebUSB in milestone 13.
