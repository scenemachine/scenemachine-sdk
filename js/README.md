# The JavaScript SDK

> **Partly built.** This guide describes the SDK as it will be. Built so far: the message format, `SceneMachine`'s device list, `set()`, `setConfirmed()`, the refresh, `sleep()`, events and reports, the built-in plugin, connecting to a real hub over WebSerial (`connect()`, reconnecting, `hub-changed`), [simulated LED strips](#simulated-leds) with every effect, and [setting up a room](#walk-through-setting-up-a-room): finding devices, blinking, pairing and settings, and the hub's room, and [firmware updates](#firmware-updates) over the radio. Not yet: WebUSB, the hub's USB name, and other plugins. See the [roadmap](../ROADMAP.md).

The SDK connects a web page to a Scene Machine hub over USB and lets you find, name, update and drive the devices in a room: our own LED strips, candles, props and flashed KAUF bulbs, and other people's (Govee bulbs, and whatever plugins add).

- **For whom:** room-running web apps, makers with their own pages, and hardware makers integrating their own devices.
- **In scope:** connecting, talking, managing. Connect to a hub, find devices, pair and name them, set their state reliably, update their firmware.
- **Out of scope:** UI, storage and animation timing. The SDK draws nothing, saves nothing, and has no idea what a "scene" is. Your page decides what the room should look like and when; the SDK makes sure the devices get it.

Plain ES modules, JSDoc types, zero dependencies; the source runs as it is, and a bundle of it is in `dist/` too. It runs wherever the browser has WebSerial: Chrome and Edge on a laptop or desktop, and a Chromebook. Safari and Firefox can't reach USB. Phones come with WebUSB (milestone 13), and then the SDK picks between the two itself.

Related: [the message format](../docs/MESSAGE_FORMAT.md) (what reaches devices), [the hub](../docs/HUB.md) (its pipes and USB protocol), [architecture](../docs/ARCHITECTURE.md) (the decisions and internals).

## Getting it

The source is the product: the files in this folder are exactly what the browser loads. `dist/` holds the same SDK bundled into one file, made from this folder by `sh js/build.sh`. Each release is published on scenemachine.org, at a path that never changes. Pick whichever suits you.

1. **One line, no tools:**
   ```js
   import { SceneMachine } from 'https://scenemachine.org/sdk/v0.5.0/scenemachine-sdk.min.mjs';
   ```
   `scenemachine-sdk.mjs` beside it is the same SDK, readable, to step through. A version's files never change, and every version stays, so a page that pins one keeps working. The same files are on jsDelivr too, from the repository's version tags: `https://cdn.jsdelivr.net/gh/scenemachine/scenemachine-sdk@v0.5.0/dist/scenemachine-sdk.min.mjs`.
2. **Copy one file.** Put `dist/scenemachine-sdk.mjs` in your project and import it. There's nothing else to install. (Or copy the whole `js/` folder and import `./js/index.mjs`, to read and step through the source as it is.)
3. **npm, later:** `npm install scenemachine-sdk`, for projects with a bundler.

`VERSION` says which release you have (`import { VERSION } from ...`): one version for the whole SDK, the Arduino library's too. A release is made by `arduino/tools/release.py`, which tags the repository and publishes the JavaScript and our firmware to scenemachine.org together ([arduino/README.md](../arduino/README.md#firmware-updates)).

**Testing your page with no hardware:** `scenemachine-sdk-fakes.mjs`, beside the SDK, has the pretend USB, hub, devices and clock the SDK's own tests use (`js/tests/fakes/index.mjs` says how).

**TypeScript:** no `.d.ts` files yet; they're planned, generated from the JSDoc. Plain JavaScript in an editor like VS Code already gets autocomplete from the JSDoc.

`index.mjs` exports `SceneMachine`, `SceneMachinePlugin` (built in; exported as the worked example of a plugin), the optional `SimulatedLedsPlugin`, and `VERSION`. `GoveeLanPlugin` (milestone 12) and `colors`, a starter set of named colors, are still to come.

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
 │  │ SceneMachinePlugin   GoveeLanPlugin   (yours)            │           │
 │  │ each turns a state into what its devices understand     │           │
 │  └──────────┬─────────────────┬────────────┬───────────────┘           │
 │             ▼                 ▼            ▼                           │
 │        pipe: ESP-NOW     pipe: HTTP     pipe: UDP     (pipe: serial)   │
 │             └────────┬────────┴────────────┘                           │
 │                      ▼                                                 │
 │   Hub      speaks to the hub firmware: requests out, answers in        │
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
import { SceneMachine } from 'https://scenemachine.org/sdk/v0.5.0/scenemachine-sdk.min.mjs';
const sm = new SceneMachine();   // our own devices work out of the box

sm.on('hub-changed', ({ connected, problem }) => statusLabel.textContent = connected ? 'Hub ready' : problem);
sm.on('devices-changed', ({ list }) => console.log(list.length, 'devices'));

connectButton.onclick = () => sm.connect();   // the chooser; only needed the first time

sm.set({ type: 'led' }, { effect: 'flame', color: '#ff3300', fade: 500 });
```

Our own devices describe themselves: when the hub connects, the devices paired with it join `sm.devices`, with the names, tags and settings they keep in their own flash. There's nothing for the page to save. (`loadDevices()` is for devices that can't keep anything: simulated strips today, other brands' bulbs later.)

After the first `connect()`, a page that reloads, or a hub that's unplugged and plugged back in, reconnects by itself.

### Connecting

The first time, `connect()` shows the browser's chooser, from a click. After that the SDK finds the hub by itself: when the page loads (in a fraction of a second), when the hub is plugged back in, and when another tab lets go of it. It opens each port the browser remembers for this page and keeps the first that answers like a hub, so a remembered candle or test board is never mistaken for one ([HUB.md](../docs/HUB.md#the-usb-link)).

When there's no hub, `problem` says why, and so does `hub-changed`:

| `problem` | Means | What the SDK does |
|---|---|---|
| `none` | No hub has been chosen yet, or none is plugged in | Waits for `connect()` or a plug-in |
| `busy` | The hub is open in another tab or program | Tries again every 3 s, so closing the other tab hands it over |
| `lost` | The hub was unplugged, or stopped working | Reconnects when it's plugged back in |
| `not-a-hub` | The board picked in the chooser didn't answer like a hub | Waits for another `connect()` |
| `no-answer` | The hub stopped answering, often because another program (a serial monitor) is reading its port | Lets go, and tries again every 3 s |
| `cancelled` | The chooser was closed (only from `connect()`) | Nothing |
| `no-usb` | This browser can't reach USB serial ports | Nothing; suggest Chrome or Edge on a computer |

[examples/01-connect](../examples/01-connect/) shows each one, in plain words.

## Concepts

### Hub and devices

The **hub** is the board on USB. It reaches **devices** by ESP-NOW radio (ours, KAUF bulbs included), on the local network (Govee), or on a serial wire. One `SceneMachine` talks to one hub, and so to one room.

Every device has a **record**: who it is (`id`, `plugin`), what you call it (`name`, `type`, `tags`), and what it reported (firmware, signal). See [The device record](#the-device-record).

**A device keeps its own name, tags and settings.** `addDevice()` stores them on the device itself, in flash, along with its hub's MAC, and the device obeys only that hub from then on. Every state then goes out as one broadcast addressed by name, type or tags, and each device decides for itself whether it's meant: a strip tagged `odd` acts on "strips tagged odd" and ignores the rest.

**So the devices are the record of the room.** When a hub connects, the SDK asks who's there, and the devices paired with that hub join `sm.devices`, as they describe themselves; `devices-changed` fires. A page doesn't have to save anything for our own devices. (Other brands' bulbs can't keep anything, so with their plugins, in milestone 12, a page will save their records and load them with `loadDevices()`. Simulated strips are loaded that way today.)

### State, not commands

You never tell a device to *do* something. You tell it what it should *be*, as a plain object of keys and values:

```js
{ effect: 'flame', color: '#ff3300', speed: 0.6, fade: 200 }   // an LED strip
{ effect: 'solid', color: '#000000', fade: 2000 }              // fade to black over 2 s
{ on: true }                                                   // a fog machine
{ locked: false }                                              // a maglock
{ color: '2700K', brightness: 0.5 }                            // warm white, half bright
```

- **A state replaces the device's whole state.** Anything you don't name goes back to the device's own default. `{ effect: 'solid', color: '#ff0000' }` after a flame is a red solid at default speed and brightness, not a red flame.
- **`fade` belongs to the change**, not the state: how long the device takes to get there, done on the device so it's smooth. It isn't remembered or re-applied.
- **Devices do their best.** A strip runs a flame; a bulb flickers; a custom build does whatever suits it ([ARCHITECTURE.md](../docs/ARCHITECTURE.md), decision 8).
- **Defaults and animations are yours.** The room's resting look ("under-table red, over-lights flames") and any animation that leaves it and comes back live in your page, as a series of `set()` calls with fades. See [A spooky flash](#walk-through-a-spooky-flash).

### Colors and whites

A `color` is either `'#rrggbb'` or a white given by its temperature, like `'2700K'` (warm) or `'6500K'` (daylight). `brightness`, from 0 to 1, is separate. You describe the light you want; each device turns it into its own LEDs, whether it has red, green and blue only, an extra white LED, or warm and cool whites ([MESSAGE_FORMAT.md, "Color and white"](../docs/MESSAGE_FORMAT.md#color-and-white)). So the same page works in rooms with different hardware.

**Still to come:** `colors`, a small set of named colors, as plain objects you can spread into a call and extend with your own. It isn't in `index.mjs` yet; this is how it will look:

```js
import { SceneMachine, colors } from './js/index.mjs';

sm.set({ type: 'bulb' }, { ...colors.warmDim });                    // { color: '2700K', brightness: 0.06 }
sm.set({ type: 'led' }, { ...colors.blood, effect: 'throb' });

const myColors = { ...colors, vaultGreen: { color: '#00ff66', brightness: 0.8 } };
```

Names stay in JavaScript; only the values go into the message, so devices never need to know a name.

### Filters

The first argument of `set()` and `setConfirmed()` says which devices:

| Filter | Matches |
|---|---|
| `{}` | every device in the room (no fields, no narrowing) |
| `{ type: 'led' }` | every strip |
| `{ tags: ['odd'] }` | every device tagged `odd` |
| `{ tags: ['over', 'odd'] }` | every device tagged both `over` and `odd` (every listed tag must match) |
| `{ name: 'over-03' }` | that one device |
| `{ type: 'led', tags: ['odd'] }` | strips tagged `odd` (fields combine with AND) |

A filter is just an object, and each field narrows it; so does each extra tag. For "over *or* under", make two calls, or give those devices a shared tag (`ambient`). Careful with `{}`: since a state replaces, `set({}, { effect: 'solid', color: '#ffffff' })` also reaches the maglock, which, missing `locked`, returns to its default. Aim effects at types or tags.

### set() and setConfirmed()

Same arguments, one difference: whether you wait to hear back.

- **`set(filter, values)`** is fire and forget. It goes out at once (as a broadcast, sent ×5 for our devices). You don't await it. It's for anything with an ongoing look: lights, effects, the fog machine.
- **`await setConfirmed(filter, values)`** asks each matching device directly for a "got it", resending every 250 ms, and resolves when all have answered (within 2 seconds, or `{ timeoutMs }`). If any never does, it rejects with an error listing them (`err.missing`). It's for things that must happen: a lock, a one-shot prop. It costs more radio traffic, so don't use it for every light.

Both are remembered and refreshed, below.

### Devices talk back

Props don't only listen. A keypad is solved, a button is pressed, a drawer is opened. There are two kinds of signal back, for two different needs:

- **Events: something happened, once.** `solved`, `pressed`, `card-scanned`. Each arrives at your page **exactly once**: the device keeps resending it until the hub acknowledges it, and the SDK drops any duplicates. Listen with `sm.on('device-event', ...)`.
- **Reports: how something is right now.** A drawer is open, a card is on the reader, the battery is at 40%. The device sends them when they change and again in its regular status, so the latest value always gets through even if one is lost. They appear on the device record as `reported`, and fire `device-changed`.

```js
sm.on('device-event', ({ device, event, values }) => {
  if (device.name === 'vault-keypad' && event === 'solved') openVault();
});

sm.on('device-changed', ({ device, changes }) => {
  if (changes.reported) drawerIcon.dataset.open = device.reported.drawer === 'open';
});
```

Use an event when your game must react to a moment, and a report when it needs to know a state, for example to tell the operator a drawer was left open before the next group comes in.

### Why lost packets don't matter

Radio loses packets: even on a quiet bench, 0.2–1% of them ([ARCHITECTURE.md, "What we measured"](../docs/ARCHITECTURE.md#what-we-measured)). So:

- **Every call gets a sequence number**, always higher than the last one: the number of tenths of a second since the start of 2026, or one more than the last if that's higher. So the numbers keep rising after a page reloads, as long as a page averages fewer than 10 states a second.
- **The SDK re-sends each device's latest state about once a second** (`refreshMs`), with its original sequence number.
- **A device applies a sequence number only if it's newer** than the last one it applied, and ignores the rest.

A device that missed a change catches up within a second, and one that heard it ignores the repeat, so a fade never restarts. A device that was unplugged, or reset, comes back to the right state on its own. You never write retry code.

## The SceneMachine class

### Constructor

```js
new SceneMachine({
  plugins,           // extra plugins (Govee, yours); ours is always built in
  firmwareManifest,  // URL of the firmware manifest; default: ours, on scenemachine.org
  refreshMs,         // how often latest states are re-sent; default 1000, 0 for never
  statusMs,          // how often plugins are asked for device status; default 10000
})
```

### Methods

| Method | Returns | What it does |
|---|---|---|
| `SceneMachine.support()` | `{ usb, via }` | Static. Whether this browser can reach a hub at all, and how (`'webserial'` today; `'webusb'` too from milestone 13; `null` on an iPhone or Safari), so a page can say "Use Chrome on a laptop or Chromebook" before anyone clicks. |
| `connect()` | `Promise<void>` | Shows the browser's chooser (filtered to ESP32 boards that can be hubs) and connects to the board picked, if it answers like a hub. Must be called from a click. Only needed once: after that the page reconnects by itself ([Connecting](#connecting)). Rejects with `err.code`: `cancelled`, `busy`, `not-a-hub`, `lost` or `no-usb`. |
| `disconnect()` | `Promise<void>` | Closes the hub; stops reconnecting until `connect()` again. |
| `connected` | `boolean` | Whether a hub is connected and answering. |
| `hub` | `object \| null` | The hub's own report ([HUB.md, "The report"](../docs/HUB.md#the-report)): `{ kind, protocol, firmware, chip, usb, mac, channel, queue, room, ... }`, plus `via`, the USB API in use. `usb` is how the board connects (`otg`, `jtag` or `bridge`), which decides what it can do ([HUB.md](../docs/HUB.md#hub-boards)). `null` while no hub is connected. |
| `problem` | `string \| null` | Why there's no hub, as a code ([Connecting](#connecting)); `null` while one is connected. |
| `setHubIdentity({ name, room, url })` | `Promise<{ hub, unsupported, missed }>` | Names the hub after its room. The room (letters, digits, `.`, `_`, `-`, up to 32) is kept on every hub, and given to each device paired through it; a new name is sent to the devices already paired here, and any that didn't answer come back in `missed`. The USB name and plug-in landing page need a hub that starts its own USB, on an S2 or S3 (`hub.usb` is `'otg'`); other hubs list them in `unsupported`. A hub given a new name or landing page restarts to show it, and this resolves once it's back. Names and URLs are printable ASCII without `"` or `\`. Rejects with `err.code = 'too-long'` for a room over 32, a name over 60 or a URL over 200 characters, and a `TypeError` for a character they can't have. |
| `loadDevices(records)` | `void` | Replaces the device list with records your page keeps, such as simulated strips (no event). Our own devices join by themselves when a hub connects. |
| `devices` | `object[]` | A copy of every device record, live fields included. |
| `device(name)` | `object \| undefined` | One record by name. |
| `set(filter, values)` | `void` | Sends a state, remembers it, refreshes it. Throws if a message would be too long. |
| `setConfirmed(filter, values, { timeoutMs })` | `Promise<{ confirmed }>` | As `set`, then waits for every device's "got it". Rejects with `err.missing`. |
| `discover({ timeoutMs })` | `Promise<object[]>` | Asks who's there, and listens for `timeoutMs` (default 1500). Every device in range answers, in this room or not: `{ id, plugin, nickname, name, type, tags, settings, board, firmware, paired, room }`, where `paired` is `'here'`, `'other'` (with that `room`) or `'none'`. Ones paired here join or update the list; ones another room took leave it. The SDK asks by itself whenever a hub connects. |
| `identify(deviceOrFound)` | `Promise<void>` | Makes one device blink for 3 seconds, in the room or not. |
| `addDevice(found, { name, tags, ...settings })` | `Promise<object>` | Pairs a found device in no room with this hub (the hub hands it the room key), stores the name, tags and settings given on it, and adds it to the list. Fires `devices-changed`. Rejects with `err.code`: `paired-elsewhere` (it's in another room, and has to leave it first), `no-key` (its firmware is from before signed messages), `no-answer`; or a `TypeError` for a name another device has. |
| `updateDevice(name, { name, tags, ...settings }, { keep })` | `Promise<object>` | Renames, retags or changes the settings of a device: a strip's `pixels`, `order`, `power`, `reversed`, `window`, or a sketch's own. They show at once. With `keep` (the default) the device also keeps them, and any changed before without it, through power cuts; `{ keep: false }` is for trying a change out. `tags: []` clears the tags. Fires `devices-changed`. |
| `removeDevice(name)` | `Promise<{ unpaired }>` | Unpairs it, which puts its settings back to its sketch's, and drops it from the list. One that doesn't answer is dropped anyway, with `unpaired` false: if it was only switched off, it's still paired, and joins the list again when it's next heard. Fires `devices-changed`. |
| `checkFirmware({ found })` | `Promise<object[]>` | Who's behind the manifest: the room's devices, any found ones passed in, and the hub: `[{ name, device, hub, current, latest, entry }]` ([Firmware updates](#firmware-updates)). Only devices whose sketch names its firmware can be checked. Rejects with `err.code = 'manifest'` if the list can't be read. |
| `updateFirmware(items, { onProgress })` | `Promise<object[]>` | Sends new firmware to what `checkFirmware()` gave, one at a time, the hub last; `onProgress({ name, percent })`. Resolves with `[{ name, ok, error }]`. |
| `on(event, fn)` / `off(event, fn)` | `void` | Listen and stop listening. |
| `sleep(ms)` | `Promise<void>` | Waits `ms` milliseconds: for timing steps in an animation. The same clock the SDK uses inside, so tests can run it instantly. |

### Effects as data

For a page that lets people pick an effect and its settings, the SDK describes every LED effect ([EFFECTS.md](../docs/EFFECTS.md#the-list-as-data)):

```js
import { LIGHT_EFFECTS, LIGHT_KEYS } from './js/index.mjs';

LIGHT_EFFECTS.map(e => e.label);   // ['Solid', 'Stripes', 'Throb', 'Flame', 'Lightning', 'Strobe', 'Sparkle', 'Off']
LIGHT_EFFECTS.find(e => e.name === 'strobe').keys;
// [{ key: 'color', kind: 'color', label: 'Color', default: '#ffffff' },
//  { key: 'accent', kind: 'color', label: 'Background', default: '#000000' },
//  { key: 'rate', kind: 'number', label: 'Rate', min: 0, max: 1, step: 0.001, default: 0.25, warnAbove: 0.3 },
//  { key: 'duty', kind: 'number', label: 'Flash length', min: 0, max: 1, step: 0.001, default: 0.1 }]
LIGHT_KEYS;   // brightness and fade, which every effect takes
```

- **Kinds:** `color` (`'#rrggbb'` or a white like `'2700K'`), `colors` (a list, up to `max`), `number` (`min` to `max` in `step`s, with a `unit` if it has one) and `positions` (points along a strip, up to `max`).
- **Defaults are what a device does without the key.** A key with no `default` is the device's own choice: lightning's `burst` is random. So a form can leave a key out until someone changes it.
- **`warnAbove`** marks where a setting gets unsafe for some people: a strobe above 0.3 flashes more than 3 times a second.
- **Labels** are English defaults; show your own if you like.
- The lists are frozen. Copy before changing.
- **`kelvinToRgb(kelvin)`** gives the red, green and blue an RGB strip mixes for a white (`kelvinToRgb(2700)` is `{ r: 255, g: 166, b: 86 }`), for showing a white on the page as a strip shows it.

### Events

| Event | Payload | When |
|---|---|---|
| `hub-changed` | `{ connected, hub, problem }` | The hub connects, reconnects, goes away or restarts, or its report changes (including after `setHubIdentity()`). Also once when the page starts, after the first look for a hub, so a page always hears where things stand. |
| `device-changed` | `{ device, changes }` | One device's live fields change: online, offline, signal, firmware, or what it `reported`. For updating the screen; nothing to save. |
| `devices-changed` | `{ list }` | The room's device list changed: a device joined (found when a hub connected, or added), left, or was renamed, retagged or set up anew. |
| `device-event` | `{ device, event, values }` | A device signalled that something happened (`solved`, `pressed`). Exactly once per happening. |
| `error` | `{ error, context }` | Something failed in the background (a refresh, a status poll) with nothing to reject. |

### The device record

```js
{
  // the device itself (kept on our devices; loadDevices() for the rest)
  id: '02:00:00:00:00:01',      // the chip's MAC, or the plugin's own id
  plugin: 'scenemachine',       // which plugin owns it
  name: 'over-03',              // unique in the room
  type: 'led',
  tags: ['over', 'odd'],
  nickname: 'ace-alpine-bear', // made from the MAC; null for other brands
  settings: { pixels: 371, order: 'grb', power: 12000, reversed: 0,
    window: 0 },                // the device's settings (a strip's, here)
  data: {},                     // the plugin's own (a Govee bulb's IP, say)

  // live (reported, never saved)
  kind: 'candle', board: 'esp32c6', firmware: '0.2.0',   // the chip, as it says
  online: true, rssi: -71, lastSeen: 1764170000000,
  reported: { drawer: 'open', battery: 40 },   // the device's latest report
}
```

Names and tags may use letters, digits, `.`, `_` and `-` ([MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md)), a name up to 32 characters and the tags up to 64 in all; `addDevice()` and `updateDevice()` refuse anything else.

## Walk-through: setting up a room

### The hub's identity

The first step of setup: plug in the hub and name it after the room. Every hub, whatever its board, remembers its room, and gives it to each device it pairs, so another room's page can say whose a device is ([HUB.md](../docs/HUB.md#the-hubs-identity)). An S2 or S3 hub also shows up under the name the page gives it, "Scene Machine - Choshu North", in the browser's chooser, and with a landing page, plugging it in brings up a notification that opens the room's page. It restarts to take a new name, so the hub drops off USB for a second or two; `setHubIdentity()` waits until it's back.

```js
// "Use this hub for this room" button.
async function claimHub (room) {
  if (!sm.connected) await sm.connect();
  if (sm.hub.room && sm.hub.room !== room.id) {
    // ask first: "This hub belongs to another room. Move it here?"
  }
  const { unsupported } = await sm.setHubIdentity({
    name: `Scene Machine - ${room.name}`,
    room: room.id,
    url: `https://scenemachine.app/r/${room.id}`,
  });
  if (unsupported.length > 0) {
    // "This hub can't show the room's name in the browser, but it knows its room."
  }
}

// On every connect: is this the right hub?
sm.on('hub-changed', ({ connected, hub }) => {
  if (connected && hub.room && hub.room !== currentRoom.id) {
    // warn: "This is the hub for another room." Send nothing until the operator decides.
  }
});
```

The SDK doesn't refuse a hub from another room by itself: a page might be moving a hub on purpose. It reports `hub.room`, and the page decides.

### Adding devices

A room setup page is UI over five calls. Here is all of its device logic; the UI is comments. Nothing is saved by the page: each device keeps its own name, tags and settings, and when a hub connects, the SDK asks who's there and the room's devices join `sm.devices` by themselves. [`examples/04-room-setup/`](../examples/04-room-setup/) is this, with a plain UI.

```js
const sm = new SceneMachine();
sm.on('devices-changed', ({ list }) => {
  // draw the room's devices: one row each, with Blink and Set up buttons
});

// "Find devices" button.
async function scan () {
  if (!sm.connected) await sm.connect();
  const found = await sm.discover();
  // found: [{ id, plugin, nickname, name, type, tags, settings, board,
  //   firmware, paired: 'here' | 'other' | 'none', room, pk }]
  // one row per device not here yet: its nickname, a Blink button, and an Add
  // button for those in no room; for one in another room, say how it can leave:
  // "This belongs to choshu-north: unpair it there, or switch it off and on 5 times."
  return found.filter(f => f.paired !== 'here');
}

// A row's Blink button.
const blink = found => sm.identify(found);

// A row's Add button, with what the user typed.
async function add (found, { name, tags }) {
  return sm.addDevice(found, { name, tags });
  // devices-changed has fired: the device is in the room's list
}

// Counting a strip's pixels: show each length as it's tried, then keep one.
async function tryLength (name, pixels) {
  await sm.updateDevice(name, { pixels }, { keep: false });
  sm.set({ name }, { effect: 'stripes', colors: ['#00ff00', '#101010', '#ff0000'],
    starts: [0, 1, pixels - 1] });   // the first pixel green, the last red
}
const saveLength = name => sm.updateDevice(name, {});   // keep what's showing
```

A device in another room can't be added (`addDevice()` rejects with `err.code = 'paired-elsewhere'`): it has to leave that room first, unpaired by its hub, or switched off and on 5 times quickly. After a hub swap, that's how a room's devices come back: switch them off and on 5 times at the breaker, then add them all ([SECURITY.md](../docs/SECURITY.md#taking-a-device)).

## Walk-through: a spooky flash

The room's resting look and the timing belong to your page. The SDK just delivers each step.

```js
const ROOM_DEFAULT = [
  [{ tags: ['under'] }, { effect: 'solid', color: '#ff0000' }],
  [{ tags: ['over'] },  { effect: 'flame', color: '#ff6600', speed: 0.5 }],
  [{ type: 'bulb' }, { effect: 'solid', color: '#ffb070', brightness: 0.4 }],
];

// Returns the room to its resting look.
function showDefault (fade = 1500) {
  for (const [filter, values] of ROOM_DEFAULT) sm.set(filter, { ...values, fade });
}

// A white flash, a slow purple dim, then back to normal.
async function spookyFlash () {
  const lights = [{ type: 'led' }, { type: 'bulb' }];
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

## Walk-through: a puzzle that opens a door

The keypad tells the page it was solved; the page decides what happens.

```js
sm.on('device-event', async ({ device, event }) => {
  if (device.name !== 'vault-keypad' || event !== 'solved') return;
  sm.set({ name: 'vault-keypad' }, { effect: 'solid', color: '#00ff00', fade: 300 });
  await openVault();                   // the lock walk-through above
  spookyFlash();                       // and a little celebration
});
```

The keypad's firmware only says "solved". Which door opens, and what the room does about it, belongs to your page, so the same keypad can open a different door in the next game.

## Firmware updates

The SDK reads a **manifest**, a small JSON file next to the firmware images. Ours is at `https://scenemachine.org/firmware/manifest.json`, with the hub, our LED firmware and the KAUF bulb; a maker hosts their own and passes its URL as `firmwareManifest` ([arduino/README.md, "Firmware updates"](../arduino/README.md#firmware-updates)).

```json
{
  "updated": "2026-11-29",
  "images": [
    { "name": "hub", "board": "esp32c3", "version": "0.3.0",
      "url": "hub-esp32c3-0.3.0.bin", "size": 972592,
      "sha256": "Q2Vy...", "signature": "M35L..." },
    { "name": "kauf-bulb", "board": "esp8266", "version": "0.3.0",
      "url": "kauf-bulb-esp8266-0.3.0.bin.gz", "size": 298675,
      "sha256": "kn8i...", "signature": "txy_..." }
  ]
}
```

Each device reports its firmware's name (`firmwareName`, from its sketch's `me.setFirmware(name, version)`), its chip (`board`) and its version (`firmware`), so finding its image is a lookup. `url` is relative to the manifest. `sha256` and `signature` are URL-safe base64; the signature is the publisher's, over the image's name, board, version, size and SHA-256, and only the device checks it, before it takes a byte ([SECURITY.md](../docs/SECURITY.md#firmware)). The SDK checks the download's size and SHA-256, so a bad download fails before a minute of sending.

```js
const behind = await sm.checkFirmware({ found });   // found: devices not added yet, too
// [{ name: 'ceiling', current: '0.3.0', latest: '0.3.1', hub: false, ... },
//  { name: 'hub', current: '0.3.0', latest: '0.3.1', hub: true, ... }]

const results = await sm.updateFirmware(behind, {
  onProgress: ({ name, percent }) => { bars[name].value = percent; },
});
// [{ name: 'ceiling', ok: true }, { name: 'hub', ok: false, error }]
```

- **One at a time,** devices first, then the hub, which restarts and reconnects by itself. About 25 to 45 seconds for a 1 MB ESP32 image, 15 for a bulb's.
- **Devices show it,** dark blue rising to bright cyan (a strip fills as it goes), and restart on the new firmware at the end, so update between games. Afterwards the SDK asks who's there, so the new versions show.
- **A refused update** fails with `error.code` `'refused'` and `error.why`: `name` or `board` (not this device's image), `older`, `sig` (not signed by the publisher it trusts), `size` (it won't fit), `hash` (the image isn't the one signed) or `flash`. `'no-answer'` if the device goes quiet, `'manifest'`, `'download'` or `'corrupt'` before it starts.
- **A device in no room** takes an update from any hub, so a fresh one can be brought up to date before it's added; a paired one only from its own hub.

Each plugin delivers its own way: ESP-NOW chunks for ours, KAUF bulbs included ([MESSAGE_FORMAT.md, "Firmware updates"](../docs/MESSAGE_FORMAT.md#firmware-updates)). Plugins without an `update()` (Govee) are never behind.

## Writing a plugin

A plugin is a class that teaches the SDK one family of devices. The built-in `SceneMachinePlugin` is written exactly like yours; `SceneMachine` creates it itself, so nobody imports it, and you pass only your extra plugins.

### The contract

```js
class MyPlugin {
  static id = 'my-family';        // stored in each device record's `plugin`
  static refresh = true;          // false: the SDK won't re-send states to these devices
  static needsHub = true;         // false: apply() is called with no hub too (hub is then null)

  // Finds devices of this family, in this room or not. -> [{ id, plugin, nickname,
  // name, type, tags, settings, board, firmware, paired: 'here' | 'other' | 'none', room }]
  async discover (hub, { timeoutMs, clock }) {}

  // Sends one state to some devices. With confirm, resolves { confirmed: [ids] }.
  // clock is the SDK's clock (now, setTimeout, sleep): use it, not timers.
  async apply (hub, devices, values, { seq, filter, fade, confirm, timeoutMs, clock }) {}

  // -> { online, rssi, firmware, ... } for one device; the SDK polls it every statusMs.
  async status (hub, device) {}

  // Optional:
  // Called once when the hub connects: pass device signals up through room:
  // known(id), heard(id, rssi), event(id, name, values), report(id, values),
  // setUp(found) (a device said how it's set, as discover() gives it),
  // pairedHere(id) (it signs, so listen only to what checked out),
  // error(error, context).
  listen (hub, room) {}
  async identify (hub, deviceOrFound) {}                    // blink
  // These three resolve with the device as it now is, as discover() gives it.
  async pair (hub, found, { room, clock }) {}               // claim it for this hub
  async unpair (hub, device, { clock }) {}                  // let it go, settings reset
  async configure (hub, device, changes, { keep, clear, clock }) {}   // name, tags, settings
  async update (hub, device, image, entry, { onProgress, clock }) {}  // image: bytes; entry: its manifest entry
}
```

`apply()` gets the devices the filter matched within this plugin, plus the `filter` itself, so a plugin whose devices understand filters (ours) can send one broadcast instead of one message each.

### The hub's pipes

Plugins never touch USB. They get `hub`, with four pipes (more in [HUB.md](../docs/HUB.md)):

| Pipe | Calls |
|---|---|
| `hub.espnow` | `broadcast(message)`, `send(mac, message)` (resolves on the radio's ack), `on('message', fn)` with `{ from, rssi, message }` |
| `hub.serial` | `write(line)`, `on('line', fn)`: the hub's wired UART port, a line of text at a time |
| `hub.http` | `request({ method, url, body, timeoutMs })` → `{ status, body }`, made by the hub on the local network |
| `hub.udp` | `send(ip, port, payload)`, `scan(group, port, payload, { listenPort, timeoutMs })` → `[{ ip, payload }]` |

The network pipes need the hub on Wi-Fi; on a hub without it they reject with `err.code = 'no-lan'`.

### Example: Govee bulbs over their LAN API

```js
// Govee bulbs with "LAN Control" switched on in the Govee Home app.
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

  async apply (hub, devices, values) {
    const msgs = toGovee(values);   // [{ cmd: 'turn', data: { value: 1 } }, { cmd: 'colorwc', ... }]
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

// Our state, in Govee's terms: no effects, so a flame is a warm color.
function toGovee ({ effect, color, brightness = 1 }) {
  if (effect === 'off' || !color) return [{ cmd: 'turn', data: { value: 0 } }];   // no color: the default, off
  const white = /^(\d+)K$/i.exec(color);           // '2700K' -> the bulb's white mode
  const colorwc = white
    ? { color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: Math.min(9000, Math.max(2000, +white[1])) }
    : { color: rgb(color), colorTemInKelvin: 0 };
  return [
    { cmd: 'turn', data: { value: 1 } },
    { cmd: 'brightness', data: { value: Math.round(brightness * 100) } },
    { cmd: 'colorwc', data: colorwc },
  ];
}

// '#ff8800' -> { r: 255, g: 136, b: 0 }
const rgb = hex => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
```

(A flickering Govee flame would be the SDK streaming colors through `hub.udp` about 20 times a second: a later version.)

### Simulated LEDs

`SimulatedLedsPlugin` is a plugin whose devices exist only on the page: LED strips drawn on a canvas. They're devices like any other, in the room's list with names and tags, so one `set()` can reach real strips and simulated ones together, and a page can be built and tried with no hardware at all ([`examples/03-hello-leds/`](../examples/03-hello-leds/)).

```js
import { SceneMachine, SimulatedLedsPlugin } from './js/index.mjs';

const leds = new SimulatedLedsPlugin();
const sm = new SceneMachine({ plugins: [leds] });
sm.loadDevices([
  { id: 'sim-1', plugin: 'simulated-leds', name: 'candle', type: 'led',
    tags: ['candle'], settings: { pixels: 3 } },
]);
leds.show(sm.device('candle'), canvas);   // draws it every frame; returns stop()
sm.set({ tags: ['candle'] }, { effect: 'flame', fade: 2000 });
```

- **It draws what a strip shows.** It runs the same effects as the Arduino library, in [`js/effects/`](effects/), from the very message a device would get, and both are checked against the same frames ([`docs/test-vectors/effects.json`](../docs/test-vectors/README.md#effectsjson)). On screen, dim levels are lifted to look as an LED looks to the eye. Still to tune: the colors on screen are fairly far from what a real strip shows (seen beside the candle); the pixels match, but the lift (a gamma of 2.2) and perhaps each color's own strength need fitting by eye, LED against screen.
- **It needs no hub** (`static needsHub = false`), always confirms, and isn't refreshed.
- **It's set up like a strip.** Its `settings` are a real strip's: `pixels`, `reversed` and `window` change what it draws, and `sm.updateDevice()` changes them; `sm.identify()` makes it blink.
- `colors(device, ms)` gives every pixel's color at a moment, and `draw(device, ctx, ms)` draws them once on a canvas: one bar per pixel in a row, or rows of squares for a long strip. They're the shape a simulator for any plugin would take.

Simulated Govee bulbs and other brands could follow the same pattern.

### The built-in plugin, in short

`SceneMachinePlugin` drives our own devices over ESP-NOW (and serial):

- `discover`: broadcasts `who` and collects the `iam` and `cfg` answers for `timeoutMs` ([MESSAGE_FORMAT.md, "Setting devices up"](../docs/MESSAGE_FORMAT.md#setting-devices-up)).
- `apply`: one broadcast message with the filter in it (`toTags=odd`, made by `toMessage()`; see [MESSAGE_FORMAT.md](../docs/MESSAGE_FORMAT.md)), so one packet reaches every match. With `confirm`, one unicast per device with `ack=1`, retried until it answers or time runs out.
- `pair` / `unpair` / `configure` / `identify`: messages to one device's MAC, resent until it answers with its settings (3 seconds at most), except a blink.
- `update`: the image in acked ESP-NOW chunks.
- `listen`: turns `evt=` and `rep=` messages from our devices into events and reports, answers each event with `got=`, and drops duplicates ([MESSAGE_FORMAT.md, "Messages from devices"](../docs/MESSAGE_FORMAT.md#messages-from-devices)). From a device paired here, it takes only what the hub says checked out (`auth` `ok`); a forged or replayed message never reaches the page ([HUB.md, "Signing"](../docs/HUB.md#signing)).

## Files

Built so far are marked ✓; the rest is planned.

```
js/
  README.md                 this guide
✓ index.mjs                 the one entry point: SceneMachine, the plugins and the effects as data; colors later
✓ lighteffects.mjs          LIGHT_EFFECTS and LIGHT_KEYS: every LED effect's keys, as data for a form
  colors.mjs                a starter set of named colors (plain objects)
✓ SceneMachine.mjs          the one public class, a thin front for internal/Room.mjs
✓ Emitter.mjs               on() / off()
  plugins/
  ✓ SceneMachinePlugin.mjs  our devices, always loaded by SceneMachine.mjs
  ✓ SimulatedLedsPlugin.mjs LED strips drawn on the page
    GoveeLanPlugin.mjs
  effects/
  ✓ math.mjs                FastLED's 8-bit math, the twin of SceneMachineMath.cpp
  ✓ effects.mjs             the list of effects and their layers, the twin of SceneMachineEffects.cpp
  ✓ tools.mjs               reading a state's settings, for every effect
  ✓ solid.mjs ...           one file for each effect, the twins of arduino/src/effects/
  internal/
  ✓ UsbLink.mjs             finds the hub and stays connected; choose() picks WebSerial (WebUSB later)
  ✓ SerialLink.mjs          one open WebSerial port, as lines in and out
    WebUsbLink.mjs          WebUSB, the hub's vendor interface
  ✓ Hub.mjs                 the hub protocol: ids, pacing, the report, the espnow pipe
  ✓ Room.mjs                the core: everything SceneMachine does
  ✓ Registry.mjs            the device list, filters, latest states
  ✓ names.mjs               every board's nickname, the twin of SceneMachineNames.cpp
  ✓ clock.mjs               the real clock (tests use a fake one)
  ✓ seq.mjs                 sequence numbers
  ✓ message.mjs             toMessage() / fromMessage(), encodeMessage() / decodeMessage(): objects to messages and back
  tests/
  ✓ index.html              open it in a browser to run every test
  ✓ run.mjs                 or from a terminal: node js/tests/run.mjs
  ✓ runner.mjs              the tiny test runner, shaped like QUnit (no dependencies)
  ✓ all.mjs                 the list of test files
  ✓ message.test.mjs        the shared vectors, round trips and fuzzing
  ✓ effects.test.mjs        the shared frames, the math, the simulator
  ✓ lighteffects.test.mjs   the effects as data, held to the simulator
  ✓ fuzz.mjs                seeded random values
  ✓ core.test.mjs           the emitter, sequence numbers, the registry and filters
  ✓ room.test.mjs           set(), the refresh, the public class
  ✓ plugin.test.mjs         confirmed states, events and reports
  ✓ hub.test.mjs            the hub protocol: probe, pacing, timeouts, restarts
  ✓ usb.test.mjs            finding the hub, busy, lost, reconnecting, every problem code
  ✓ names.test.mjs          the nicknames, against the shared words
  ✓ setup.test.mjs          who's there, blink, pairing, settings, letting go
    manual/
    ✓ serial-probe.html     logs what WebSerial really does, word for word
    ✓ hub-e2e.html          the whole chain on a real hub and Listener
  ✓ helpers.mjs             a ready-made room with three devices
    fakes/
    ✓ FakeClock.mjs         a clock tests move by hand
    ✓ FakeHub.mjs           a hub that records what's sent and plays devices
    ✓ FakeSerial.mjs        a fake navigator.serial, copying what Chrome does, with pretend boards
    ✓ FakeDevice.mjs        a device answering setup messages as the Arduino library does
      (later)               a fake navigator.usb
```

The internals and their rules are in [ARCHITECTURE.md](../docs/ARCHITECTURE.md#under-the-hood).
