# Flashing a KAUF bulb

From a bulb fresh out of the box to a Scene Machine device. You need the bulb in a lamp you can switch on and off, a phone, a computer on the same Wi-Fi, and the firmware image: download the latest from [scenemachine.app/firmware/kaufbulb](https://scenemachine.app/firmware/kaufbulb/), or build it yourself (step 1).

> **Followed once,** with a KAUF A15 on stock firmware v1.96 (2026-11-29). Steps 2 to 5 say what we saw.

## 1. Make the image

Skip this with the downloaded `SceneMachineKaufBulb-x.x.x.bin.gz`. To build your own instead, build the sketch (Sketch → Export Compiled Binary, or `sh arduino/tests/build.sh SceneMachineKaufBulb`), and compress the `.bin` it makes:

```
gzip -9 -k SceneMachineKaufBulb.ino.bin
```

The bulb takes `.bin.gz` images, which are smaller: on a 1 MB bulb, the new image has to fit beside the stock one while it's uploaded.

## 2. Put the bulb on your Wi-Fi

KAUF's stock firmware needs a Wi-Fi network before it shows its web page. **Use a phone for this step.** A laptop that joins a network with no internet often drops it after a few seconds and goes back to a network it knows, so the page never loads.

1. Screw the bulb into the lamp and switch it on.
2. A bulb with no network to join waits about 15 seconds, then opens its own Wi-Fi, named **`kauf-bulb-<six letters and digits> v<its firmware version>`** (like `kauf-bulb-1a2b3c v1.96`; KAUF's documents call it "Kauf Bulb Hotspot").
3. Join it from your phone. A sign-in page should open by itself; if it doesn't, browse to `http://192.168.4.1/`. (If that shows "Scene Machine bulb, rescue mode", you've joined another bulb's rescue Wi-Fi, which uses the same address: go back and pick the `kauf-bulb` one.)
4. Pick your Wi-Fi network, give its password, and save. The page warns against WLED firmware; that's about WLED, not this. The bulb restarts and joins your network.

A bulb that was set up before already knows a network, and skips the hotspot. To make it forget (to open the hotspot again), switch it off and on 9 times, each time for under 10 seconds.

## 3. Find the bulb's page

From any computer on the same network, browse to `http://kauf-bulb-<the same six>.local/` (like `http://kauf-bulb-1a2b3c.local/`). If that name doesn't load, find the bulb's address in your router's list of devices, and use that. KAUF's page shows the bulb's controls and settings.

## 4. Upload our firmware

1. On the bulb's page, find the firmware update (OTA) section.
2. Choose `SceneMachineKaufBulb.ino.bin.gz`, and upload it. It takes a couple of seconds; the page says "Firmware file uploaded successfully".
3. **Wait, and don't switch the bulb off.** It flashes yellow for a moment, then goes dark for about 15 seconds while it installs the new firmware and restarts.

Or from a terminal, the same upload:

```
curl -F "update=@SceneMachineKaufBulb.ino.bin.gz" http://kauf-bulb-1a2b3c.local/update
```

## 5. Check it's ours

After those 15 dark seconds, the bulb **glows a low red**: that's our firmware, waiting to be told what to do. It's no longer on your Wi-Fi, and its `kauf-bulb` page is gone for good.

## 6. Add it to a room

With a hub plugged in, open [examples/04-room-setup](../../../examples/04-room-setup/): Find devices, and the bulb shows up by its nickname, as a `bulb`. Blink it to be sure, then Add it. From now on, newer firmware reaches it from the same page, over the radio: **Check for updates**, then **Update** ([README.md, "Updates"](README.md#updates)).

## If something goes wrong

- **It never glows red, or goes dark, or needs new firmware:** rescue mode. Once our firmware is on it:
  1. **On,** then **off** until it has really gone dark. *(1)*
  2. **On** until it shows **red**, then off for a beat, until it's dark. *(2)*
  3. **On** until it shows **orange**, then off for a beat. *(3)*
  4. **On** until it shows **yellow**, then off for a beat. *(4)*
  5. **On,** and leave it on: it **throbs green**. *(5)*

  No color at an **On** means the off before it was too short: start again from step 1. While it throbs green, it has its own Wi-Fi, `SceneMachine-<nickname>`, until it's switched off. Join that from a computer and browse to `http://192.168.4.1/`. Press **Choose firmware file** and pick the `SceneMachineKaufBulb-x.x.x.bin.gz`: it uploads straight away, the button says "Uploading...", and then the page says **Success!** in green. The bulb restarts on the new firmware and its network closes, so the page stops loading: that's expected. Rejoin your own Wi-Fi; the setup page shows the bulb's firmware version, to check it took. (Firmware 0.2.3 and older show amber instead of the traffic light, close the network after 10 minutes, and have a plainer page with an Upload button.)
- **The upload is refused as too big:** check it's the `.bin.gz`, not the `.bin`.
- **Don't flash WLED, or other firmware not made for these bulbs.** KAUF warns against it; their pins and power aren't what other firmware expects.
