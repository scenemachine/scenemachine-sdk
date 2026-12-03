# SceneMachineKaufBulb

Firmware that turns a KAUF smart bulb into a Scene Machine device.

> **Working on a KAUF A15.** Flashed from stock firmware by [FLASHING.md](FLASHING.md), it pairs with an ESP32 hub and takes the room's states. Tried first on a plain ESP8266 board: pairing, signing, the power budget, blink and rescue mode ([roadmap](../../../ROADMAP.md), milestone 10). Updated over the radio from 0.3.0 (milestone 11).

KAUF makes RGBWW smart bulbs (A15, A19, BR30) with an ESP8266 inside, sold ready for Home Assistant. Unlike most smart bulbs, they're made to take custom firmware: their stock firmware has a web page that takes a new image over Wi-Fi.

With this firmware, a KAUF bulb stops being a Wi-Fi bulb. It's one of our own devices, on the radio:

- **Found and paired from the room setup page,** by its nickname, like a strip or a candle, and set up the same way: its name, tags and settings, kept on the bulb.
- **Signed,** so only its own room's hub can drive it ([SECURITY.md](../../../docs/SECURITY.md)).
- **Running the room's effects itself,** as a strip of one pixel: a flame flickers, a throb throbs, and fades are smooth. A white (`color: '2700K'`) goes to its white LEDs, warm and cool mixed to match, which looks far better than red, green and blue mixed.
- **No Wi-Fi, after the first flash.** No venue network, no router, no channel to agree on.

## Why our own firmware, and not a Wi-Fi plugin?

KAUF's stock firmware is good, and a page could drive it over the venue's Wi-Fi. But that puts the room's network in the loop: the hub on the Wi-Fi, every bulb on the Wi-Fi, the radio on whatever channel the router picks, and a room that breaks when the venue changes its password. Our devices never need any of that, and with our firmware, neither does the bulb. It also gets everything our devices have: pairing, signing, settings, effects run on the bulb, and firmware updates over the radio.

## Keeping the bulb safe

**A bulb can cook itself.** It's built to shed the heat of about one channel's worth of LEDs, not all five at full at once. One of our test bulbs went dark for good after a while with red, green, blue and both whites all at full. So `SceneMachineLight` holds the bulb to two limits, every frame, whatever a page asks for:

- **Each channel at most 80%,** KAUF's own figure (their firmware's `max_power`, "a little bit extra headroom"), and **blue at 60% of that**, as KAUF's firmware holds it ("blue really overpowers red and green"). Every level is scaled, never cut off, so a color keeps changing smoothly all the way up.
- **All the channels together at most one channel's full.** If a frame would add up to more, all of them are dimmed evenly to fit. A white at full is shared between the two white LEDs; a color between red, green and blue.

Neither can be raised from the radio. They're in the sketch, and the budget can't go past one channel's full without changing the library.

Two smaller things, also as KAUF's firmware does them: the radio sends at 17 dBm, not its full 20.5, for a little less heat; and the PWM is the ESP8266's phase-locked one, which sets a new level without holding up the loop (the default held it up to 4 ms a channel, 50 times a second; measured, the worst stall went from 15 ms to 1 ms).

**On its first start, the firmware wipes what KAUF's left behind:** KAUF's settings, which include your Wi-Fi network's name and password in plain text, and the chip's own Wi-Fi settings. Our firmware uses neither, and a bulb that's passed on shouldn't carry them.

## Updates

From 0.3.0 on, a bulb is updated like any of our devices: the room setup page's **Check for updates** finds a newer image in our [firmware list](https://scenemachine.app/firmware/kaufbulb/), and **Update** sends it over the radio, about 15 seconds. The bulb glows from dark blue to bright cyan meanwhile, then restarts on it, glowing its low red ([MESSAGE_FORMAT.md, "Firmware updates"](../../../docs/MESSAGE_FORMAT.md#firmware-updates)). It takes only images named `kauf-bulb`, for the ESP8266, signed with our key.

1 MB is room enough: the image goes in gzipped (about 290 KB), beside the running one, and the ESP8266 unpacks it at the restart. The ESP8266 can't keep the old image once it has switched, so a bulb has no rollback: a bulb release is tried on an ESP8266 test board first, rescue mode included, because rescue mode is a bulb's way back from a bad image.

A bulb on 0.2.x (before updates) needs one last rescue-mode upload to get 0.3.0.

## Rescue mode

The bulb has no USB port, so if anything kept it off the radio (a bug, a firmware mistake), there would be no way back in short of opening it up. So: **switch it on 5 times in a row,** each time **off until it has really gone out (about 5 seconds)** and **on for under 10 seconds.** An off that's too short doesn't count: the bulb's power supply keeps the chip running through it. Each counted switch-on shows a traffic light, fading in: **red** at the second, **orange** at the third, **yellow** at the fourth, held while the count lasts, so you can see each one count. In practice: leave it on until the color shows, off for a beat until it's really dark, and on again. Only switch-ons count, not crashes, so a bug can't reset a bulb.

- Like every Scene Machine device, it forgets its room ([taking a device](../../../docs/SECURITY.md#taking-a-device)).
- It also opens its own Wi-Fi, `SceneMachine-<its nickname>`, open, and **throbs green**, until it's switched off. (It's the bulb's own network: not KAUF's, and not yours.) Join it from a computer and open `http://192.168.4.1/`: the rescue page says what to do. Choosing the firmware file (from [scenemachine.app/firmware/kaufbulb](https://scenemachine.app/firmware/kaufbulb/)) uploads it; a green "Success!" means the bulb is restarting on the new firmware, back on the radio, and its network then closes. The setup page shows the firmware's version, to check it took. A file that isn't firmware for the bulb is refused, in red, and nothing changes.

Why no time limit? Reading the steps and finding the file takes longer than any sensible limit, and the green throb makes a bulb left in rescue mode hard to miss: switching it off and on once, normally, ends it. Anyone near the bulb could upload while it's open, but only someone at its power can open it.

## What it shows

- **At power-up,** a low red glow, the brand's: alive, and not yet told anything.
- **Asked to blink,** its whites flash.
- **Then,** whatever the room sends it.

## Pins and parts

From KAUF's own ESPHome configuration ([kauf-bulb.yaml](https://github.com/KaufHA/kauf-rgbww-bulbs)):

| Channel | Pin |
|---|---|
| Red | GPIO4 |
| Green | GPIO12 |
| Blue | GPIO14 |
| Cool white (6600 K) | GPIO5 |
| Warm white (2800 K) | GPIO13 |

PWM at 250 Hz, as KAUF's. The A15 is rated 5 W at most. Most KAUF bulbs have 1 MB of flash (some newer ones 4 MB, marked "(4m)" after the model number on the housing; our A15 has no such mark); the sketch is built for 1 MB with a small file system for its settings (`eesz=1M64`). Its image is about 390 KB.

## Building it

In the Arduino IDE, add the ESP8266 boards (Preferences → Additional boards manager URLs: `https://arduino.esp8266.com/stable/package_esp8266com_index.json`, then install "esp8266" in the Boards Manager), pick **Generic ESP8266 Module**, Flash Size **1MB (FS:64KB OTA:~470KB)**, and Sketch → Export Compiled Binary. Or from a terminal:

```
sh arduino/tests/build.sh SceneMachineKaufBulb
```

Then follow [FLASHING.md](FLASHING.md).

## Open questions

- **Whether one channel's full is the right budget, or too cautious.** The A15 is rated 5 W at most (on its housing); KAUF's documents don't say how that's shared between the channels.
- **Whether the stock firmware's Wi-Fi details survive the flash.** Not relied on: this firmware doesn't use Wi-Fi except in rescue mode.
