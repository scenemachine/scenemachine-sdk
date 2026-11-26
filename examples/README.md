# Examples

> **Design: not built yet.** See the [roadmap](../ROADMAP.md).

Small, single web pages, each showing one piece of the SDK working with real hardware. Each is one folder with an `index.html`, importing the SDK straight from [`../../js/`](../js/README.md), so it always runs the current code.

Planned:

| Example | Shows |
|---|---|
| `01-connect/` | connecting to a hub, and what happens when it's unplugged and plugged back in |
| `02-set/` | color and effect controls for every device in range |
| `03-add-devices/` | finding devices, making one blink, naming and tagging it |
| `04-spooky-flash/` | a timed animation that returns the room to its resting look |
| `05-lock/` | a confirmed state, and what to do when a device doesn't answer |
| `06-firmware/` | checking for new firmware and installing it |

## Running them

They need a web server, because browsers only allow USB on secure pages: `https://` or `http://localhost`. Any static server works, from the repository's root:

```sh
python3 -m http.server 8000
# then open http://localhost:8000/examples/01-connect/
```

They will also run live on the project's GitHub Pages site, which serves this repository as it is.

You'll need Chrome or Edge on a laptop or Chromebook, or Chrome on Android, and a hub on USB.
