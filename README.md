# Scene Machine SDK

**Make a room come alive.** Lights that flicker like candles, lamps that change on cue, a lock that clicks open when the players solve the puzzle, all reacting together, the moment you press a button.

Scene Machine is an open platform for running special effects: in an escape room, around a Jubensha table, in a haunted house, or for your home RPG table.

This project is by [Rabbit Hole Recreation Services](https://rabbithole.rs). For many years, our scrappy team of mad scientists has built award winning escape rooms and the USA's first dedicated Jubensha studio. Our games are narrative and immersive, and part of how we do that is with sounds, lights, and music. This repo shares some of the tricks we've learned.

> **Early days.** The designs are written in the open, and the code is following them: a web page, a hub, LED strips and KAUF bulbs already work together, with pairing, signed messages and updates over the radio. Some docs still describe what's planned, and say so at the top; see the [roadmap](ROADMAP.md) for what's built so far.

## Why this exists

Why not just buy some smart bulbs and an app? We tried. Effects in a room usually mean one of three things: expensive show-control gear and someone in a booth to run it; a pile of smart-home apps that each control their own brand and don't talk to each other; or a tangle of homemade gadgets, each built for one room and understood by one person. And all of them tend to depend on Wi-Fi, which in a hotel ballroom or a busy venue is exactly what you can't count on.

We wanted something simpler: one small, cheap hub that talks to every device by its own radio, no Wi-Fi needed; one plain language that every device understands, from our LED strips to a little Arduino on a wire; and any web browser as the controller. Tell the room "candles flicker, the table goes red", and it happens, reliably, even when a radio packet gets lost along the way.

That's what this is: an SDK, short for "software development kit", the code and instructions you need to build with Scene Machine. It's open source so nobody has to start from scratch the way we did: use our designs as they are, build your own devices that join in, or connect the gear you already have.

## How it works

You need three things:

```
   your phone, laptop or Chromebook          (just a web browser)
              │
              │  a USB cable
              ▼
   the hub: a small, affordable board        (open source, plugged in near the room)
              │
              │  radio, Wi-Fi, or a plain wire
              ▼
   your devices: LED strips, candles, bulbs, fog, locks, sound
```

1. **Open your browser.** Chrome or Edge on a laptop, desktop or Chromebook (phones later), and go to https://scenemachine.app, or build your own site using this SDK.
2. **Plug in your USB hub.** You can buy one from us, or build your own from the open Arduino designs. Any ESP32 board should work, needing just a few dollars in parts.
3. **Pair your devices.** Connect to our own open-source LED strips, candles and props, or use devices you may already own from other brands like Govee and Sonos. KAUF smart bulbs take our firmware and become our own devices. 

After that, you tell the room what to look like ("strips: flames; table: deep red; fog: on"), and the hub makes it happen. 

## Works with

The aim is to work with as many devices and platforms as we can. Each is a small add-on, called a plugin, that teaches the hub how to talk to a new family of devices.

| Devices | Status |
|---|---|
| Scene Machine LED strips and candles, on an ESP32-C3 or S3 | Works ([Leds](arduino/examples/Leds/Leds.ino), flashed from the browser) |
| Your own props, built with the Arduino library | Works ([Building a device](arduino/README.md#building-a-device)) |
| KAUF smart bulbs, flashed with our firmware | Works ([SceneMachineKaufBulb](arduino/examples/SceneMachineKaufBulb/README.md)) |
| Govee lights (over your home network, no cloud) | Planned |
| Philips Hue | Planned |
| Sonos speakers | Planned |
| Zigbee lights and switches (IKEA, Hue and others), straight from the hub | Planned |
| Matter devices | Later |
| Home Assistant, as a bridge to hundreds more brands | We'd like to |

Don't see yours? Plugins are short, and anyone can write one. See [Writing a plugin](js/README.md#writing-a-plugin).

## What's open

Everything you need to build your own setup:

- **The JavaScript SDK,** for web pages that run a room.
- **The Arduino library,** for building devices and the hub on cheap ESP32 boards.
- **The message format,** the simple text messages every device understands, so anything that can read a line of text can join in, even a tiny Arduino on a wire.
- **The hub's firmware.**

All of it under the [MIT license](LICENSE), © Rabbit Hole Recreation Services, Limited: use it, change it, sell things built with it.

## Who it's for

- **Room builders** (escape rooms, Jubensha shops, haunts, immersive theater) who want effects that just work, without a control booth.
- **Makers and hobbyists** who want to build their own lights and props, or build the world's coolest TTRPG environment.
- **Developers** who want to drive real-world effects from a web page.
- **Hardware makers** who want their own devices to join a Scene Machine room.

## Alternatives

Scene Machine isn't the only way to bring a room to life, and some of these are excellent at what they do. Here's a quick, honest guide. (If you've had success with a cool platform, we'd love to hear about it.)

| Project | What it's great at | Why you might pick Scene Machine instead (or as well) |
|---|---|---|
| **Escape room game software** ([Escape Room Master](https://escaperoommaster.com/), Houdini, Cluemaster, MORTY) | Running the game itself: timers, hint screens, game-master dashboards, and in some cases puzzle automation. Mostly paid subscriptions. | We focus on the effects: lights, sound and props reacting around the room. Free and open source, and it can run alongside your game software. |
| **Puzzle controllers** (e.g. FrightProps' [EscapeKeeper](https://www.frightprops.com/escapekeeper.html)) | Ready-made boxes that drive maglocks, solenoids and sensors, wired to one place. | Our devices are small, cheap and wireless, spread around the room, and driven from a browser. |
| **[Home Assistant](https://www.home-assistant.io/) with [ESPHome](https://esphome.io/) and [Node-RED](https://nodered.org/)** ([Node-REDscape](https://github.com/umar14/node-redscape) adapts it for escape rooms) | Huge device support and powerful automations, all open source. The best choice for a smart home. | It needs a small server running and a reliable Wi-Fi network. Scene Machine needs neither: our devices talk to the hub by radio, so it works in a venue whose Wi-Fi you don't control. We'd like to connect to Home Assistant too. |
| **[WLED](https://github.com/wled/WLED)** | Superb open-source firmware for LED strips on ESP32 boards, with a phone app and over a hundred effects. | WLED is about LED strips; Scene Machine is about the whole room (strips, bulbs, fog, locks and sound) changing together on a cue. A WLED plugin would be a natural one to write. |
| **[xLights](https://xlights.org/) and [Falcon Player](https://falconchristmas.github.io/)** | Holiday-style pixel light shows, sequenced to music on a timeline, played back from a Raspberry Pi. | Those shows are planned in advance and play from start to finish. A game is live: effects follow what the players do, from moment to moment. |
| **[QLab](https://qlab.app/)** | Theater show control on a Mac: cue lists for sound, video and lighting, with MIDI, OSC and DMX. | It runs on a Mac and expects theater gear. Scene Machine runs in a browser on almost anything, with inexpensive wireless devices. |

## For developers

- [The JavaScript SDK](js/README.md): connect to a hub, add devices to a room, set their state.
- [The Arduino SDK](arduino/README.md): what a device does, and the library to build one.
- [The message format](docs/MESSAGE_FORMAT.md): the messages devices receive.
- [The hub](docs/HUB.md): its firmware and how the browser talks to it.
- [Effects](docs/EFFECTS.md): the standard LED effects (draft).
- [Architecture](docs/ARCHITECTURE.md): the decisions behind it all, and why.
- [Security](docs/SECURITY.md): what could go wrong over the radio, and what stops it.
- [Vocabulary](docs/VOCAB.md): what each word means here.
- [Examples](examples/README.md): small web pages that show each piece working.
- [Contributing](CONTRIBUTING.md) and the [roadmap](ROADMAP.md).
