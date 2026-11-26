# The JavaScript SDK

> **Design: not built yet.** This guide describes the SDK as it will be. See the [roadmap](../ROADMAP.md).

The SDK connects a web page to a Scene Machine hub over USB and lets you find, name, update and drive the devices in a room: our own LED strips, candles and props, and other people's (KAUF and Govee bulbs, and whatever plugins add).

- **For whom:** room-running web apps, makers with their own pages, and hardware makers integrating their own devices.
- **In scope:** connecting, talking, managing. Connect to a hub, find devices, pair and name them, set their state reliably, update their firmware.
- **Out of scope:** UI, storage and animation timing. The SDK draws nothing, saves nothing, and has no idea what a "scene" is. Your page decides what the room should look like and when; the SDK makes sure the devices get it.

Plain ES modules, JSDoc types, zero dependencies, no build step. It runs wherever the browser has WebSerial or WebUSB: Chrome and Edge on a laptop, a Chromebook, Chrome on Android. The SDK picks between them itself.

Related: [the wire format](../docs/WIREFORMAT.md) (what reaches devices), [the hub](../docs/HUB.md) (its pipes and USB protocol), [architecture](../docs/ARCHITECTURE.md) (the decisions and internals).

## Getting it

The source is the product: the files in this folder are exactly what the browser loads. Pick whichever suits you.

1. **One line, no tools:**
   ```js
   import { SceneMachine } from 'https://cdn.jsdelivr.net/gh/scottlininger/scenemachine-sdk@v0.1.0/js/index.mjs';
   ```
   jsDelivr serves this repository straight from its version tags. (It needs the repository to be public.)
2. **Copy the folder.** Put `js/` in your project and import `./js/index.mjs`. There's nothing else to install.
3. **npm, later:** `npm install scenemachine-sdk`, for projects with a bundler.

**TypeScript:** every release includes `.d.ts` type files, generated from the JSDoc. Plain JavaScript in an editor like VS Code gets the same autocomplete from the JSDoc.

`index.mjs` exports `SceneMachine` and the optional plugins (`GoveeLanPlugin`, `KaufPlugin`).

## How it fits together

You make **one object**, a `SceneMachine`. Everything else is inside it.

```
                    your page (anyone's web app)
                 │  calls methods, listens with on()
                 ▼
 ┌──────────────── SceneMachine  (the one object you make) ───────────────┐
 │  holds ALL the state: the hub, every known device, its name/type/tags, │
 │  firmware, last seen, signal, and the latest state each was told       │
 │                                                                        │
 │  sm.set({ tags: ['odd'] }, { effect: 'flame', fade: 200 })             │
 │        │                                                               │
 │        ▼  "which plugin owns each matching device?"                    │
 │  ┌─ plugins ───────────────────────────────────────────────┐           │
 │  │ SceneMachinePlugin   KaufPlugin   GoveeLanPlugin  (yours)│           │
 │  │ each turns a state into what its devices understand     │           │
 │  └──────────┬─────────────────┬────────────┬───────────────┘           │
 │             ▼                 ▼            ▼                           │
 │        pipe: ESP-NOW     pipe: HTTP     pipe: UDP     (pipe: serial)   │
 │             └────────┬────────┴────────────┘                           │
 │                      ▼                                                 │
 │   Hub      speaks to the hub firmware: lines out, replies in           │
 │                      ▼                                                 │
 │   UsbLink  WebSerial or WebUSB, whichever is best: chooser, reconnect  │
 └──────────────────────┬─────────────────────────────────────────────────┘
                        ▼  USB cable
                  the hub board ── radio / LAN ──► devices
```

- **SceneMachine:** the public class. Keeps the device list and each device's latest state, routes calls to plugins, runs the refresh loop, fires events.
- **Plugins:** one per device family. The only public extension point.
- **Hub** (internal): the hub firmware's protocol, offered to plugins as four pipes ([HUB.md](../docs/HUB.md)).
- **UsbLink** (internal): the USB connection itself. It asks the browser what it has and uses the best of WebSerial and WebUSB ([HUB.md, "The USB link"](../docs/HUB.md#the-usb-link)); the rest of the SDK never knows which.

There's always a hub. Even other brands' network devices go through it, because a browser can't send UDP or reliably reach devices on the local network.

## Quick start

```js
import { SceneMachine } from './js/index.mjs';
const sm = new SceneMachine();   // our own devices work out of the box

sm.loadDevices(JSON.parse(localStorage.getItem('devices') || '[]'));
sm.on('devices-changed', ({ list }) => localStorage.setItem('devices', JSON.stringify(list)));
sm.on('hub-changed', ({ connected }) => statusLabel.textContent = connected ? 'Hub ready' : 'No hub');

connectButton.onclick = () => sm.connect();   // the chooser; only needed the first time

sm.set({ type: 'strip' }, { effect: 'flame', color: '#ff3300', fade: 500 });
```

After the first `connect()`, a page that reloads, or a hub that's unplugged and plugged back in, reconnects by itself.

## Concepts

### Hub and devices

The **hub** is the board on USB. It reaches **devices** by ESP-NOW radio (ours), on the local network (KAUF, Govee), or on a serial wire. One `SceneMachine` talks to one hub, and so to one room.

Every device has a **record**: who it is (`id`, `plugin`), what you call it (`name`, `type`, `tags`), and what it reported (firmware, signal). See [The device record](#the-device-record).

### State, not commands

You never tell a device to *do* something. You tell it what it should *be*, as a plain object of props:

```js
{ effect: 'flame', color: '#ff3300', speed: 0.6, fade: 200 }   // an LED strip
{ effect: 'solid', color: '#000000', fade: 2000 }              // fade to black over 2 s
{ on: true }                                                   // a fog machine
{ locked: false }                                              // a maglock
{ blink: true }                                                // "here I am"
```

- **A state replaces the device's whole state.** Anything you don't name goes back to the device's own default. `{ effect: 'solid', color: '#ff0000' }` after a flame is a red solid at default speed and brightness, not a red flame.
- **`fade` belongs to the change**, not the state: how long the device takes to get there, done on the device so it's smooth. It isn't remembered or re-applied.
- **Devices do their best.** A strip runs a flame; a bulb flickers; a custom build does whatever suits it ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 8).
- **Defaults and animations are yours.** The room's resting look ("under-table red, over-lights flames") and any animation that leaves it and comes back live in your page, as a series of `set()` calls with fades. See [A spooky flash](#walk-through-a-spooky-flash).

### Filters

The first argument of `set()` and `setConfirmed()` says which devices:

| Filter | Matches |
|---|---|
| `{}` | every device in the room (no fields, no narrowing) |
| `{ type: 'strip' }` | every strip |
| `{ tags: ['odd'] }` | every device tagged `odd` |
| `{ tags: ['over', 'odd'] }` | every device tagged both `over` and `odd` (every listed tag must match) |
| `{ name: 'over-03' }` | that one device |
| `{ type: 'strip', tags: ['odd'] }` | strips tagged `odd` (fields combine with AND) |

A filter is just an object, and each field narrows it; so does each extra tag. For "over *or* under", make two calls, or give those devices a shared tag (`ambient`). Careful with `{}`: since a state replaces, `set({}, { effect: 'solid', color: '#ffffff' })` also reaches the maglock, which, missing `locked`, returns to its default. Aim effects at types or tags.

### set() and setConfirmed()

Same arguments, one difference: whether you wait to hear back.

- **`set(filter, props)`** is fire and forget. It goes out at once (as a broadcast, sent ×5 for our devices). You don't await it. It's for anything with an ongoing look: lights, effects, the fog machine.
- **`await setConfirmed(filter, props)`** asks each matching device directly for a "got it", retrying, and resolves when all have answered. If any never does, it rejects with an error listing them (`err.missing`). It's for things that must happen: a lock, a one-shot prop. It costs more radio traffic, so don't use it for every light.

Both are remembered and refreshed, below.

### Why lost packets don't matter

Radio loses packets: even on a quiet bench, 0.2–1% of them ([ARCHITECTURE.md, "What we measured"](../docs/ARCHITECTURE.md#what-we-measured)). So:

- **Every call gets a sequence number**, always higher than the last one.
- **The SDK re-sends each device's latest state about once a second** (`refreshMs`), with its original sequence number.
- **A device applies a sequence number only if it's newer** than the last one it applied, and ignores the rest.

A device that missed a change catches up within a second, and one that heard it ignores the repeat, so a fade never restarts. A device that was unplugged, or reset, comes back to the right state on its own. You never write retry code.

## The SceneMachine class

### Constructor

```js
new SceneMachine({
  plugins,           // extra plugins (Govee, KAUF, yours); ours is always built in
  firmwareManifest,  // URL of the firmware manifest; default: the official one
  refreshMs,         // how often latest states are re-sent; default 1000
  statusMs,          // how often plugins are asked for device status; default 10000
})
```

### Methods

| Method | Returns | What it does |
|---|---|---|
| `SceneMachine.support()` | `{ usb, via }` | Static. Whether this browser can reach a hub at all, and how (`'webusb'`, `'webserial'`, or `null` on an iPhone or Safari), so a page can say "Use Chrome on a laptop, Chromebook or Android" before anyone clicks. |
| `connect()` | `Promise<void>` | Shows the browser's chooser (filtered to Scene Machine boards) and opens the hub, over whichever of WebUSB and WebSerial suits this browser and hub. Must be called from a click. Rejects if the user cancels, or with `err.code = 'no-usb'` if the browser has neither. |
| `disconnect()` | `Promise<void>` | Closes the hub; stops reconnecting until `connect()` again. |
| `connected` | `boolean` | Whether a hub is open. |
| `hub` | `object \| null` | The hub's own report: `{ kind, board, firmware, channel, via }`, where `via` says which USB API is in use. |
| `loadDevices(records)` | `void` | Replaces the device list with saved records (no event). |
| `devices` | `object[]` | A copy of every device record, live fields included. |
| `device(name)` | `object \| undefined` | One record by name. |
| `set(filter, props)` | `void` | Sends a state, remembers it, refreshes it. Throws if a line would be too long. |
| `setConfirmed(filter, props, { timeoutMs })` | `Promise<{ confirmed }>` | As `set`, then waits for every device's "got it". Rejects with `err.missing`. |
| `discover({ timeoutMs })` | `Promise<object[]>` | Asks every plugin for devices that aren't in the room yet. |
| `identify(deviceOrFound)` | `Promise<void>` | Makes one device blink, named or not. |
| `addDevice(found, { name, type, tags })` | `Promise<object>` | Pairs a discovered device to this hub, stores its name and tags on it, adds it to the list. Fires `devices-changed`. |
| `updateDevice(name, { name, type, tags })` | `Promise<object>` | Renames or retags a device (on the device too). Fires `devices-changed`. |
| `removeDevice(name)` | `Promise<void>` | Unpairs it and drops it from the list. Fires `devices-changed`. |
| `checkFirmware()` | `Promise<object[]>` | Who's behind the manifest: `[{ device, current, latest }]`. |
| `updateFirmware(devices, { onProgress })` | `Promise<object[]>` | Pushes new firmware, one device at a time; resolves with each result. |
| `on(event, fn)` / `off(event, fn)` | `void` | Listen and stop listening. |
| `sleep(ms)` | `Promise<void>` | Waits `ms` milliseconds: for timing steps in an animation. The same clock the SDK uses inside, so tests can run it instantly. |

### Events

| Event | Payload | When |
|---|---|---|
| `hub-changed` | `{ connected, hub }` | The hub connects, reconnects or goes away, or its report changes. |
| `device-changed` | `{ device, changes }` | One device's live fields change: online, offline, signal, firmware. For updating the screen; nothing to save. |
| `devices-changed` | `{ list }` | The room's device list changed: a device added, removed, renamed or retagged. Save `list`. |
| `error` | `{ error, context }` | Something failed in the background (a refresh, a status poll) with nothing to reject. |

### The device record

```js
{
  // saved (what devices-changed hands you)
  id: '02:00:00:00:00:01',      // the chip's MAC, or the plugin's own id
  plugin: 'scenemachine',       // which plugin owns it
  name: 'over-03',              // unique in the room
  type: 'strip',
  tags: ['over', 'odd'],
  data: {},                     // the plugin's own (a Govee bulb's IP, say)

  // live (reported, never saved)
  kind: 'candle', board: 'xiao-c6', firmware: '1.4.0',
  online: true, rssi: -71, lastSeen: 1764170000000,
}
```

Names and tags may use letters, digits, `.`, `_` and `-` ([WIREFORMAT.md](../docs/WIREFORMAT.md)); `addDevice()` and `updateDevice()` refuse anything else.

## Walk-through: setting up a room

A room setup page is UI over four calls. Here is all of its device logic; the UI is comments. `store` stands for wherever your app keeps data.

```js
const sm = new SceneMachine({ plugins: [new GoveeLanPlugin()] });
sm.loadDevices(await store.get(`rooms/${roomId}/devices`) ?? []);
sm.on('devices-changed', ({ list }) => store.set(`rooms/${roomId}/devices`, list));

/** "Add devices" button. */
async function scan () {
  if (!sm.connected) await sm.connect();
  const found = await sm.discover({ timeoutMs: 3000 });
  // found: [{ id, plugin, kind, board, firmware, pairedElsewhere, suggested: { type } }]
  // render one row per found device: a Blink button, name/type/tags fields, an Add button;
  // warn on rows where pairedElsewhere is true ("This belongs to another room")
  return found;
}

/** A row's Blink button. */
const blink = found => sm.identify(found);

/** A row's Add button, with what the user typed. */
async function add (found, { name, type, tags }) {
  if (sm.device(name)) throw new Error(`There's already a device called ${name}`);
  const device = await sm.addDevice(found, { name, type, tags });
  // the row moves to the room's device list; devices-changed has already saved it
  return device;
}

/** The room's device list, kept live. */
sm.on('device-changed', ({ device, changes }) => {
  // update that device's row: online/offline dot, signal bars, firmware
});
```

## Walk-through: a spooky flash

The room's resting look and the timing belong to your page. The SDK just delivers each step.

```js
const ROOM_DEFAULT = [
  [{ tags: ['under'] }, { effect: 'solid', color: '#ff0000' }],
  [{ tags: ['over'] },  { effect: 'flame', color: '#ff6600', speed: 0.5 }],
  [{ type: 'bulb' }, { effect: 'solid', color: '#ffb070', brightness: 0.4 }],
];

/** Returns the room to its resting look. */
function showDefault (fade = 1500) {
  for (const [filter, props] of ROOM_DEFAULT) sm.set(filter, { ...props, fade });
}

/** A white flash, a slow purple dim, then back to normal. */
async function spookyFlash () {
  const lights = [{ type: 'strip' }, { type: 'bulb' }];
  for (const f of lights) sm.set(f, { effect: 'solid', color: '#ffffff', fade: 200 });
  await sm.sleep(400);
  for (const f of lights) sm.set(f, { effect: 'solid', color: '#200030', fade: 1000 });
  await sm.sleep(1800);
  showDefault();
}
```

If a strip misses the white flash, the refresh brings it the purple dim or the default, whichever is newest by then. It never replays a stale step.

## Walk-through: a lock

```js
async function openVault () {
  try {
    await sm.setConfirmed({ name: 'vault-lock' }, { locked: false }, { timeoutMs: 2000 });
    // it's open: tell the players
  } catch (err) {
    if (err.missing) {
      // err.missing: ['vault-lock'] never answered. Tell the operator to open it by hand.
    } else throw err;
  }
}
```

The lock stays `{ locked: false }` in the refresh until something sets it again, so a lock that resets relocks only if your page tells it to.

## Firmware updates

The SDK reads a **manifest**, a small JSON file next to the firmware images. There's an official one; a maker hosts their own and passes its URL as `firmwareManifest`.

```json
{
  "updated": "2026-12-01",
  "images": [
    { "kind": "candle", "board": "xiao-c6", "version": "1.5.0",
      "url": "candle-xiao-c6-1.5.0.bin", "size": 912384,
      "sha256": "9f2c…", "signature": "MEUCIQ…" },
    { "kind": "hub", "board": "xiao-s3", "version": "1.5.0",
      "url": "hub-xiao-s3-1.5.0.bin", "size": 1048576,
      "sha256": "41ab…", "signature": "MEQCIF…" },
    { "kind": "kauf-bulb", "board": "esp8266", "version": "2.1.0",
      "url": "kauf-a15-2.1.0.bin", "size": 378112,
      "sha256": "c07e…", "signature": "MEYCIQ…" }
  ]
}
```

Each device reports its `kind`, `board` and `firmware` version, so finding its image is a lookup. `url` is relative to the manifest. `signature` is the publisher's signature over the image, which the device checks before switching to it ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 12); the SDK only checks `sha256`.

```js
const behind = await sm.checkFirmware();
// [{ device, current: '1.4.0', latest: '1.5.0' }, ...] -> "New firmware for 6 devices. Install now?"

const results = await sm.updateFirmware(behind.map(b => b.device), {
  onProgress: ({ device, percent }) => { /* that device's progress bar */ },
});
// [{ device, ok: true }, { device, ok: false, error }]
```

Each plugin delivers its own way: ESP-NOW chunks with acks for ours, HTTP `/update` for KAUF. Plugins without an `update()` (Govee) are never behind.

## Writing a plugin

A plugin is a class that teaches the SDK one family of devices. The built-in `SceneMachinePlugin` is written exactly like yours; `SceneMachine` creates it itself, so nobody imports it, and you pass only your extra plugins.

### The contract

```js
class MyPlugin {
  static id = 'my-family';        // stored in each device record's `plugin`
  static refresh = true;          // false: the SDK won't re-send states to these devices

  /** Finds devices of this family. -> [{ id, kind, board, firmware, pairedElsewhere, data }] */
  async discover (hub, { timeoutMs }) {}

  /** Sends one state to some devices. With confirm, resolves { confirmed: [ids] }. */
  async apply (hub, devices, props, { seq, filter, fade, confirm }) {}

  /** -> { online, rssi, firmware, ... } for one device; the SDK polls it every statusMs. */
  async status (hub, device) {}

  // Optional:
  async identify (hub, deviceOrFound) {}                    // blink
  async pair (hub, found, { name, type, tags }) {}          // store name/tags/hub on the device
  async unpair (hub, device) {}
  async update (hub, device, image, onProgress) {}          // image: { bytes, version, signature }
}
```

`apply()` gets the devices the filter matched within this plugin, plus the `filter` itself, so a plugin whose devices understand filters (ours) can send one broadcast instead of one message each.

### The hub's pipes

Plugins never touch USB. They get `hub`, with four pipes (more in [HUB.md](../docs/HUB.md)):

| Pipe | Calls |
|---|---|
| `hub.espnow` | `broadcast(line)`, `send(mac, line)` (resolves on the radio's ack), `on('line', fn)` with `{ from, rssi, line }` |
| `hub.serial` | `write(line)`, `on('line', fn)`: the hub's wired UART port |
| `hub.http` | `request({ method, url, body, timeoutMs })` → `{ status, body }`, made by the hub on the local network |
| `hub.udp` | `send(ip, port, payload)`, `scan(group, port, payload, { listenPort, timeoutMs })` → `[{ ip, payload }]` |

The network pipes need the hub on Wi-Fi; on a hub without it they reject with `err.code = 'no-lan'`.

### Example: Govee bulbs over their LAN API

```js
/** Govee bulbs with "LAN Control" switched on in the Govee Home app. */
export class GoveeLanPlugin {
  static id = 'govee';
  static refresh = true;

  async discover (hub, { timeoutMs }) {
    const scan = JSON.stringify({ msg: { cmd: 'scan', data: { account_topic: 'reserve' } } });
    const replies = await hub.udp.scan('239.255.255.250', 4001, scan, { listenPort: 4002, timeoutMs });
    return replies.map(({ ip, payload }) => {
      const { data } = JSON.parse(payload).msg;
      return { id: data.device, kind: 'govee-bulb', board: data.sku, data: { ip } };
    });
  }

  async apply (hub, devices, props) {
    const msgs = toGovee(props);   // [{ cmd: 'turn', data: { value: 1 } }, { cmd: 'colorwc', ... }]
    for (const d of devices)
      for (const msg of msgs) await hub.udp.send(d.data.ip, 4003, JSON.stringify({ msg }));
    return { confirmed: [] };      // Govee doesn't answer; setConfirmed can't be used with it
  }

  async status (hub, device) {
    const [reply] = await hub.udp.scan(device.data.ip, 4003,
      JSON.stringify({ msg: { cmd: 'devStatus', data: {} } }), { listenPort: 4002, timeoutMs: 1000 });
    return { online: Boolean(reply) };
  }
}

/** Our state, in Govee's terms: no effects, so a flame is a warm color. */
function toGovee ({ effect = 'off', color = '#000000', brightness = 1 }) {
  if (effect === 'off') return [{ cmd: 'turn', data: { value: 0 } }];
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  return [
    { cmd: 'turn', data: { value: 1 } },
    { cmd: 'brightness', data: { value: Math.round(brightness * 100) } },
    { cmd: 'colorwc', data: { color: { r, g, b }, colorTemInKelvin: 0 } },
  ];
}
```

(A flickering Govee flame would be the SDK streaming colors through `hub.udp` about 20 times a second: a later version.)

### The built-in plugin, in short

`SceneMachinePlugin` drives our own devices over ESP-NOW (and serial):

- `discover`: broadcasts `who` and collects replies for `timeoutMs`.
- `apply`: one broadcast line with the filter in it (`to=tag:odd`, made by `toWire()`; see [WIREFORMAT.md](../docs/WIREFORMAT.md)), so one packet reaches every match. With `confirm`, one unicast per device with `ack=1`, retried until it answers or time runs out.
- `pair` / `unpair` / `identify`: lines to one device's MAC.
- `update`: the image in acked ESP-NOW chunks.

## Files

```
js/
  README.md                 this guide
  index.mjs                 the one entry point: SceneMachine and the optional plugins
  SceneMachine.mjs          the one public class
  Emitter.mjs               on() / off()
  plugins/
    SceneMachinePlugin.mjs  our devices, always loaded by SceneMachine.mjs: the worked example
    KaufPlugin.mjs
    GoveeLanPlugin.mjs
  internal/
    UsbLink.mjs             picks WebSerial or WebUSB (choose()) and hides which
    SerialLink.mjs          WebSerial
    WebUsbLink.mjs          WebUSB, the hub's vendor interface
    Hub.mjs                 the hub protocol and its pipes
    Registry.mjs            the device list, filters, latest states
    wire.mjs                toWire() / fromWire(): objects to lines and back
  tests/
    index.html              open it in a browser to run every test
    run.mjs                 or from a terminal: node, deno or bun
    runner.mjs              the tiny test runner (no dependencies)
    fakes/                  fake navigator.serial and navigator.usb, a fake hub
```

The internals and their rules are in [ARCHITECTURE.md](../docs/ARCHITECTURE.md#under-the-hood).
