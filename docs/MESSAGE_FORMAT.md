# The message format

> **Built:** `js/internal/message.mjs` and its tests ([roadmap](../ROADMAP.md), milestone 1). The device side is `arduino/src/SceneMachineMessage.*`, tested against the same vectors (milestone 5).

The messages our devices receive: one short piece of text each, the same whether it arrives by ESP-NOW radio, a USB cable or a plain serial cable ([ARCHITECTURE.md](ARCHITECTURE.md), decision 4). This is the contract between the [JavaScript SDK](../js/README.md) and every device, ours and anyone's built with the [Arduino SDK](../arduino/README.md). Other brands' devices (Govee, KAUF) speak their own protocols through their plugins and never see these messages.

## Objects in, messages out

**In JavaScript you only ever work with objects.** Filters, values and replies are plain objects, and no page or plugin builds a message by hand. Messages are made and read in one place, `js/internal/message.mjs`, in two layers of small pure functions:

```js
// What the SDK uses: a state in, the same shape back
toMessage({ seq: 1042, filter: { tags: ['odd'] }, values: { effect: 'flame', color: '#ff3300', fade: 200 } })
  // -> 'seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200'
fromMessage('seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200')
  // -> { seq: 1042, filter: { tags: ['odd'] }, values: { color: 'ff3300', effect: 'flame', fade: 200 } }
fromMessage('evt=solved&es=3071&tries=4')
  // -> { evt: 'solved', es: 3071, filter: {}, values: { tries: 4 } }

// Underneath: flat objects, every rule below, and what the test vectors check
encodeMessage({ seq: 1042, toTags: 'odd', effect: 'flame' })   // -> 'seq=1042&toTags=odd&effect=flame'
decodeMessage('ack=1045&name=vault-lock')                     // -> { ack: 1045, name: 'vault-lock' }
```

`fromMessage()` always returns a `filter` (with `tags` as a list, even of one) and `values` (every key that isn't reserved), plus any reserved keys present: `seq`, `ack`, `evt`, `es`, `rep`, `got`.

They are kept deliberately dumb: no escaping, no guessing, a fixed order. Keys are the same readable words as in JavaScript, and lists are sent as one comma-separated value. Anything they can't encode exactly, they refuse with an error rather than send something a device might misread.

## Messages are query strings

A message is a URL query string without the `?`: `key=value` pairs joined by `&`. So you can read one in any language with the tools you already have:

```js
new URLSearchParams('seq=1043&toType=strip&toTags=odd,over&effect=throb').get('toTags')   // 'odd,over'
```

PHP's `parse_str` and Python's `parse_qs` read them the same way. Precisely:

- **Messages follow the URL rules (RFC 3986)**, which allow `,`, `%` and `-` in a query as they are.
- **No escapes, ever.** Messages never contain `%2C`-style percent-escapes or `+` for a space. `toMessage()` refuses any value that would need one (spaces, `&`, `=`, `+`, non-ASCII), so a device never has to decode anything.
- **So don't build messages with `URLSearchParams` or `encodeURIComponent`.** They follow the stricter HTML form rules and would escape our commas and percent signs (`%2C`, `%25`). Messages are only ever made by `toMessage()`.
- **Lists are comma-separated:** `colors=ffff00,ff0080`. A common API convention (`fields=a,b,c`), and the shortest. Standard parsers hand you the whole string `'ffff00,ff0080'` to split. We don't use repeated keys (`colors=...&colors=...`) or brackets (`colors[]=...`). Languages disagree on what those mean: PHP keeps only the last repeated key, while Python and `URLSearchParams.getAll()` give a list. And both cost several characters per item.
- **Percentages** (`50%`) parse fine everywhere: a `%` not followed by two hex digits is left as it is.
- **Each key appears once.** A repeated key is a malformed message.

## Examples

| JS | The message |
|---|---|
| `set({ tags: ['odd'] }, { effect: 'flame', color: '#FF3300', fade: 200 })` | `seq=1042&toTags=odd&color=ff3300&effect=flame&fade=200` |
| `set({ type: 'strip', tags: ['over', 'odd'] }, { effect: 'throb', speed: 0.6 })` | `seq=1043&toType=strip&toTags=odd,over&effect=throb&speed=0.6` |
| `set({}, { effect: 'off' })` | `seq=1044&effect=off` |
| `setConfirmed({ name: 'vault-lock' }, { locked: false })` | `seq=1045&toName=vault-lock&ack=1&locked=0` |
| `set({ name: 'fog' }, { on: true, level: 0.33333 })` | `seq=1046&toName=fog&level=0.333&on=1` |
| `set({ tags: ['under'] }, { effect: 'stripes', colors: ['#ffff00', '#ff0080', '#00ffcc'], starts: ['0%', '40%', '75%'] })` | `seq=1047&toTags=under&colors=ffff00,ff0080,00ffcc&effect=stripes&starts=0%,40%,75%` |
| `set({ name: 'over-03' }, { effect: 'solid', color: '#ff0000', glow: 2 })` (`glow` is a custom key) | `seq=1048&toName=over-03&color=ff0000&effect=solid&glow=2` |
| `set({ type: 'bulb' }, { color: '2700K', brightness: 0.06 })` | `seq=1049&toType=bulb&brightness=0.06&color=2700k` |
| `set({ tags: ['under'] }, { effect: 'stripes', colors: ['#ff0000', '3000K', '#0000ff'] })` | `seq=1050&toTags=under&colors=ff0000,3000k,0000ff&effect=stripes` |
| a device's reply | `ack=1045&name=vault-lock` → `{ ack: 1045, name: 'vault-lock' }` |

## The rules of toMessage()

- **`seq`** is a whole number that `SceneMachine` assigns to every state it sends. No method takes a `seq`, so neither a page nor a plugin can set or reuse one. It's seeded from the clock at start so it still grows after a page reload. A device applies a message only if its `seq` is newer than the last one it applied ([JS SDK, "Why lost packets don't matter"](../js/README.md#why-lost-packets-dont-matter)).
- **Order is fixed:** `seq`, then the filter (`toName`, `toType`, `toTags`), then `ack`, then the other reserved keys (`evt`, `es`, `rep`, `got`), then every other key, sorted by character code (so capitals come first). The same object always gives the same message, byte for byte.
- **Keys in a message are the JavaScript keys**, letter for letter: `effect`, `colors`, `brightness`, `fade`. Anyone watching a serial monitor can read a message. Keys mean what [EFFECTS.md](EFFECTS.md) says, and a custom device's own keys (`locked`, `glow`) go out just the same. A key, once released, never changes meaning; new meanings get new keys. A singular and its plural (`color`, `colors`) are two different keys; each effect says which it reads, and a device treats a single value as a one-item list.
- **The filter becomes three keys:** `toName`, `toType` and `toTags` (sorted, duplicates dropped, comma-separated). A device must match every one that's present. `{}` gives none of them, meaning every device. Any other field, an empty `tags`, or `tags` given as a string (`'over,odd'`) is a `TypeError`. They start with `to` because a pairing message uses the plain words `name`, `type` and `tags` for what a device should *store*, not whom a message is *for*.
- **Keys** are letters and digits, starting with a letter, at most 12 characters (`effect`, `glow`, `colorTemp`). The reserved keys (`seq`, `toName`, `toType`, `toTags`, `ack`, `evt`, `es`, `rep`, `got`) can't be values: `toMessage()` refuses them in `values`.
- **Reserved keys have fixed kinds:** `seq`, `ack`, `es` and `got` are whole numbers from 0 to 999,999,999,999 (devices keep them in 64 bits); `toName`, `toType` and `evt` are single names, and `toTags` one or more, following the string rule.
- **Values**, the only kinds allowed:
  - **Colors:** a string `#rrggbb` (any case) is sent as lowercase `rrggbb`. A white is a color too, written as its temperature in kelvin: `'2700K'` (any case, a whole number from 1000 to 10000) is sent as `2700k`. See [Color and white](#color-and-white).
  - **Booleans:** sent as `1` or `0`.
  - **Percentages:** a string of a number and `%`, from `'0%'` to `'100%'`, is sent with its number in canonical form, rounded to 2 decimal places (`'50%'`, `'33.33%'`, `'12.5%'`). The device turns it into a position on itself; see [Positions on a strip](#positions-on-a-strip). `'150%'`, `'-5%'`, `'50 %'` and `'%'` are errors.
  - **Numbers:** finite and smaller than a trillion (10¹²) either way, rounded to 3 decimal places, written without exponents, trailing zeros or `-0` (`0.6`, `200`, `-1.25`).
  - **Strings:** letters, digits, `.`, `_` and `-` only, and not empty (`flame`, `over-03`). Nothing that could be read as a separator (`& = + , :`), no spaces, and no non-ASCII characters.
  - **Lists:** an array of the values above, sent comma-separated, in the order given (`['#ffff00', '#ff0080']` → `ffff00,ff0080`; `['0%', 40]` → `0%,40`). Elements can be of mixed kinds. There are no nested arrays, no `null` elements and no empty strings. An empty array is left out, like `null`. A one-item list is sent exactly like a single value (`['50%']` → `50%`). Unlike tags in `toTags`, value lists are never sorted, because their order is the meaning.
  - **`null` or `undefined`:** the key is left out, so the device uses its default.
  - **Anything else** is a `TypeError` naming the key: an object, a nested array, `NaN`, a space.
- **Names and tags follow the string rule**, and `addDevice()` and `updateDevice()` check them the same way, so a name that can't be addressed can't exist. **They're matched exactly, capitals and all:** `toName=MyLamp` is for `MyLamp`, not `mylamp`. Nothing lowercases them, so a page and a device agree without either guessing. Lowercase with hyphens (`over-03`) is the convention, and avoids the question.
- **Length:** the whole message must fit one ESP-NOW payload, 195 bytes today; since every character is ASCII, that's 195 characters. One byte over is a `RangeError` that quotes the message. Nothing is ever truncated.

## The rules of fromMessage()

It splits on `&` and then on the first `=`. A value containing `,` becomes an array, split on the commas. Each value or element that is a canonical number (the form `toMessage` writes: `-1.25`, `0`, never `0.50`, `007`, `-0` or `1e5`) becomes a number, and everything else stays a string, percentages and whites included (`'50%'`, `'2700k'`). **Names are always strings**, even all digits: `toName=12` is the name `'12'`.

A one-item list comes back as a single value, which is why a device must accept both. It never guesses colors or booleans: the device and the plugin know what their keys mean. So a color of only digits (`112233`) reads as a number; whoever reads `color` turns it back.

A malformed message is a `TypeError`: an empty message, a part without `=`, an empty key or value, a duplicate key, an empty list item, or any character the format never writes (a space, `#`, `+`, non-ASCII). A message over 195 bytes is a `RangeError`.

## Color and white

Many strips and bulbs have white LEDs as well as red, green and blue, and some can set how warm their white is. A state never drives those channels directly. It says **the light you want**, and each device works out its own LEDs, the same way it works out its own pixels for a [percentage](#positions-on-a-strip).

- **A color is `'#rrggbb'` or a white, `'2700K'`.** Kelvin is how bulbs are labeled: 2700 K is warm, like an old bulb; 4000 K is neutral; 6500 K is cool daylight. Because both go in the same key, a state is always either a color or a white, never both, and whites work anywhere colors do: `colors: ['#ff0000', '3000K']` gives `stripes` a warm-white band.
- **`brightness` is its own key**, 0 to 1, applied to whatever is lit, color or white. It applies to effects too (a dim flame). Default 1.
- **Each device maps it to its own LEDs:**

  | Device | `color: '#ffc0cb'` (pale pink) | `color: '2700K'` |
  |---|---|---|
  | RGB strip | red, green and blue | a warm white mixed from red, green and blue |
  | RGBW strip (one white LED, say 4000 K) | the part of the color shared by red, green and blue goes to the white LED (`rgbToRgbw`), the rest to color | the white LED, tinted warmer with a little red |
  | Warm + cool white (KAUF's `cw` and `ww`) | color channels, with white for the shared part | the two whites blended to 2700 K |
  | Govee | its RGB color mode | its white mode, `colorTemInKelvin: 2700`, kept within the bulb's range |

- **Each room's hardware is the device's business.** A device knows its own LED layout ("RGBW, white LED at 4000 K") from its settings, so the same page runs unchanged in rooms with different strips and bulbs.
- **Named colors are a JavaScript convenience**, never message values: see [Colors](../js/README.md#colors-and-whites).

## Positions on a strip

Some effects take points along a strip, such as where each band of [`stripes`](EFFECTS.md#stripes) starts. A number would be a pixel index, but every strip has its own length, and the page shouldn't have to know it. So **a position can be a percentage of the strip**, and each device works out its own pixels:

```js
// two bands, each half of whatever strip gets it: 60 LEDs or 300
sm.set({ type: 'strip' }, {
  effect: 'stripes',
  colors: ['#ffff00', '#ff0080'],
  starts: ['0%', '50%'],
});
// as a message: ...&colors=ffff00,ff0080&effect=stripes&starts=0%,50%
```

- **Either form, per value.** A plain number is still an absolute pixel (`30`); a percentage is relative (`'50%'`). The device can tell them apart by the `%`, so one list can hold both (`starts: ['0%', 30]`). Use pixels only when you know the strip.
- **How a device turns it into a pixel:** a position is a point along the strip, `percent × numLeds / 100` pixels from its start, and an LED belongs to the band its middle falls in. So `0%` is the first LED and `100%` is one past the last, the end of the strip; a pixel number like `30` starts exactly at LED 30. Ranges are half-open (from the start up to, but not including, the end), so `0%–50%` and `50%–100%` tile a strip with no LED in both and none left out, whether it has an odd or an even number. The point isn't rounded to a pixel first, so on short strips an odd LED lands where it should: 5 even bands on 9 LEDs are 2, 2, 1, 2 and 2 wide ([stripes](EFFECTS.md#stripes)).
- **Reversed and windowed strips:** a strip set up as `reversed` counts positions from its other end, and one with a `window` counts them along the whole longer strip it's part of ([Setting devices up](#setting-devices-up)). So `50%` is the middle of a room's whole run of strips, whichever board it falls on.
- **Bands are parallel lists:** `colors[i]` starts at `starts[i]` and runs, with a hard edge, to the next band's start (bands are sorted by start first); LEDs before the first start take the first color. If one list is shorter, the effect uses as many bands as the shorter list has. (Today's firmware sends the same thing as `s1`...`s8` and `c1`...`c8`, and marks a fraction of the strip with a decimal point, `0.5`, rather than `%`.)
- **Bands that fade in** are `stripes` with a `fade`: from black, `{ effect: 'stripes', colors, starts, fade: 4000 }` brings the bands up over 4 seconds.
- **Length:** each band costs about 11 characters (`ff0080,` plus `50%,`). Eight bands, the most `stripes` takes, with a tag filter come to 138 of the 195 characters allowed; with `blend`, `scroll` and `fade` too, about 175. Lists matter more than key length here: one key per band (`color1=...&start1=...`) would need about 180 for six.

## Messages from devices

Devices send messages back the same way, under the same rules: the same value kinds, the same keys, the same 195-character limit. The hub passes every message it hears up to the SDK untouched, with the sender's MAC ([HUB.md](HUB.md#messages-from-devices)), so a device never needs to name itself. Its first key says what kind of message it is:

| Message | Meaning | Example |
|---|---|---|
| `ack=<seq>` | "Got it", the answer to a confirmed state (`ack=1`) | `ack=1045&name=vault-lock` |
| `evt=<name>&es=<n>` | Something happened, once | `evt=solved&es=3071&tries=4` |
| `rep=1` | How things are now: the device's full current report | `rep=1&battery=40&drawer=open` |

**Events** are confirmed in the other direction:

```
device → hub:   evt=solved&es=3071&tries=4
hub → device:   got=3071                   (sent by the SDK, unicast to that device)
```

- **`es`** is the device's event number: started at a random value when the device boots (a random 32-bit number is plenty), then counting up. The SDK remembers the last few per device and ignores repeats, so a page sees each event exactly once.
- **The device resends** an unacknowledged event every 250 ms for 2 seconds, then every 2 seconds until it's acknowledged. It keeps up to 8 waiting, in order.
- **Event names** follow the string rule (`solved`, `pressed`, `card-scanned`). Any other keys are the event's values (`tries=4`).

**Reports** heal themselves, like states going out:

- A device sends `rep=1` with **all** its current values whenever one changes, and again with its regular status. A report replaces the previous one, just as a state does.
- Nothing is acknowledged. A lost report is replaced by the next.

`evt`, `es`, `rep` and `got` are reserved keys, like `seq`, `toName`, `toType`, `toTags` and `ack`.

## Setting devices up

Besides states, our devices take a few messages that set them up rather than show something: who's there, blink, pair, unpair and settings. They have no `seq`: a device tells them apart from states by that. A room setup page sends them through the SDK (`sm.discover()`, `identify()`, `addDevice()`, `updateDevice()` and `removeDevice()`, [JS SDK](../js/README.md#adding-devices)), and the Arduino library answers them by itself.

```
hub → everyone:  who=10291                              (who's there?)
device → hub:    iam=cheerful-coral-ghost&board=esp32c3&lib=0.1.0&paired=none&type=led
device → hub:    cfg=1&of=1&name=cheerful-coral-ghost&pixels=3&order=grb&power=0&reversed=0&window=0

hub → device:    blink=1                                (blink, so a person sees which)
hub → device:    pair=1&key=...&pk=...&room=basement    (you're in this hub's room now)
device → hub:    iam=...&paired=here&room=basement, then its cfg
hub → device:    cfg=1&keep=1&name=ceiling&pixels=371&tags=over
device → hub:    cfg=1&of=1&name=ceiling&tags=over&pixels=371&...
hub → device:    unpair=1                               (you're in no room now)
```

- **`who=<n>`** goes to everyone. Every one of our devices in range answers, whichever room it's in, after a random wait of up to a second, so a room full of devices doesn't answer all at once. The hub sends a broadcast 5 times; a device answers each `n` once, and the SDK uses a new one each time it asks.
- **`iam=<nickname>`** is the answer: the device's nickname, made from its MAC (`cheerful-coral-ghost`, [below](#nicknames)), its chip (`board`), the library's version (`lib`), its `type`, its firmware's name and version if its sketch gives them (`fwname`, `fw`), its flash in MB (`flash`), and whose it is: `paired=here` (this hub's), `other` (another hub's, with that hub's `room`), or `none`, with its public key for pairing (`pk`). Then come its settings.
- **`cfg=<part>&of=<parts>`** carries the device's settings, in as many messages as they need: its `name` and `tags`, and its own, like a strip's `pixels`. A setting with no value (no tags) is left out.
- **`blink=1`** makes it blink for 3 seconds (`blink=0` stops). Any hub may ask, so a page can show which board is which before claiming one.
- **`pair=1&key=...&pk=...&room=<room>`** claims a device in no room for the sender's room. The page doesn't send it itself: it asks the hub (`hub pair`, [HUB.md](HUB.md#requests)), which does a key exchange with the device. The device's `iam` offers a public key (`pk`, while it's in no room); the hub answers with its own (`pk`), and the room key locked with the secret the two now share (`key`). The device unlocks it, checks the pair message's own signature with it, and keeps the key, the hub's MAC and the room's name in flash. From then on it takes states only from that hub, signed, and starts its `seq` fresh ([SECURITY.md](SECURITY.md#handing-over-the-key)).
- **`room=<room>`**, alone, tells a paired device its room was renamed, so another room's page names it right. Only its own hub can send it; `sm.setHubIdentity()` sends it to every device paired here when the room's name changes.
- **`unpair=1`** lets it go: no room, and every setting back to the sketch's default.
- **`cfg=1` with settings** changes them, at once. `keep=1` also writes them to flash, with any changed before without it, so a page can try a length out and then save it. `reset=<keys>` puts settings back to the sketch's defaults, and `clear=tags` empties the tags, since a message can't carry an empty value. The device answers with all its settings as they now are.

**Whom a device obeys.** A device in no room obeys any hub, signed or not: that's what lets a board fresh from flashing work with the examples. Once paired, it obeys only messages signed with its room's key, from its own hub, and newer than the last ([Signed messages](#signed-messages)), for states, settings, unpairing and renaming; any hub can still ask `who` or ask it to blink. Only a device in no room can be paired: it leaves a room when its hub unpairs it, when `unpair=1` is typed on its USB port, or when it's switched off and on 5 times quickly, each time on for under 10 seconds ([SECURITY.md](SECURITY.md#taking-a-device)).

### Signed messages

Once a device is paired, every message between it and its hub is signed ([SECURITY.md](SECURITY.md#level-2-a-savvy-guest)). The signature goes on the end, after the message:

```
seq=1043&toName=vault-lock&locked=1&sig=01TGnGmd           a state: its seq is its counter
cfg=1&keep=1&pixels=371&ctr=5122&sig=Hdp89VOM              anything else: a ctr, then the signature
evt=solved&es=3071&ctr=88&sig=d_Wz80rH                     from a device: the same
```

- **`sig`** is the first 6 bytes of HMAC-SHA256, worked out with the room key over everything before `&sig=`, written as 8 characters of URL-safe base64 (letters, digits, `-` and `_`).
- **`ctr`** is the sender's counter: it only goes up, even across restarts, and a receiver drops anything not newer than the last it took. States don't carry one; their `seq` does the job.
- **Both ride outside the message.** They go in the rest of the radio's 250-byte packet, and are checked and taken off before the message is read, so the message itself, its 195 characters and its rules don't change, and the page never sees them: the hub signs what it sends, and checks what it hears, passing it up with how it went ([HUB.md](HUB.md#messages-from-devices)).
- **`cfg`, `keep`, `of`, `reset`, `clear`, `ctr` and `sig`** can't be setting names.

**Settings** are kept with the device, not the page. A device's settings are its name, its tags, and whatever its sketch adds (`me.addSetting("threshold", 40)`); a strip adds five ([SceneMachineLeds.h](../arduino/src/SceneMachineLeds.h)):

| Setting | Meaning | Example |
|---|---|---|
| `name` | what the page calls it; its nickname until set | `ceiling` |
| `tags` | its tags | `over,odd` |
| `pixels` | how many pixels the strip has | `371` |
| `order` | the order it takes its colors in | `grb` |
| `power` | the most it may draw, in milliamps; 0 for no limit | `12000` |
| `reversed` | 1 if the strip runs the other way | `0` |
| `window` | where it sits in a longer strip: its start, then the whole length; 0 if on its own | `150,400` |

What the sketch sets is each one's default; what the page sets wins, and stays after a power cut or a reflash. The type is the sketch's alone: it's what the board was built to be. `cfg`, `keep`, `of`, `reset` and `clear` can't be settings.

### Nicknames

Every board has a nickname from the moment it starts, three words made from its MAC: an adjective, a color, material, place or weather (`crystal`, `swamp`, `storm`), and a noun: an animal, a fantasy creature or an adventurer (`otter`, `griffin`, `ninja`), like `cheerful-coral-ghost`. Each word is one byte of the MAC's last three, the part that's different on every chip a maker sells, from a list of 256 ([`docs/test-vectors/names.json`](test-vectors/names.json), which both the Arduino library and the JS SDK are held to). Each list is the 256 most common words of its kind that suit, ranked by how often they're used in English (the `wordfreq` library's scores), with short words favored, so a nickname is easy to read aloud and spell. So nothing is stored, two boards of the same make never share one, and a nickname reads back to its MAC. A device goes by its nickname until the page or its sketch gives it a name.

## Firmware updates

A device whose sketch names its firmware (`me.setFirmware("kauf-bulb", "0.3.0")`) can be updated over the radio, through the hub, from a page (`sm.checkFirmware()` and `sm.updateFirmware()`, [JS SDK](../js/README.md#firmware-updates)). The image comes from a **manifest**, and is signed by its **publisher**, whose public key the device holds: ours unless its sketch names another ([SECURITY.md](SECURITY.md#firmware)). It's sent in **chunks**, a window at a time, and the device switches to it only once all of it has come and checks out ([SceneMachineUpdate.h](../arduino/src/SceneMachineUpdate.h)).

```
hub → device:  upd=kauf-bulb&v=0.3.1&board=esp8266&size=298675&sha=Mx...   (what the image is)
hub → device:  upd=sig&sig=M35L...                                         (its publisher's signature)
device → hub:  upd=ok&have=0                                               (it's genuine: go on)
hub → device:  [chunk 0] [chunk 240] ... [chunk 3600]                      (16 chunks)
device → hub:  upd=have&have=3840                                          (where it got to)
...
device → hub:  upd=done                                                    (checked; restarting on it)
```

- **`upd=<name>`, with `v`, `board`, `size` and `sha`,** says what the image is: the firmware's name, its version, the chip it's for, its size in bytes, and its SHA-256 in URL-safe base64. `down=1` asks for an older version on purpose. A device refuses at once an image for another firmware name or board, or an older version (`upd=no&why=name`, `board`, `older`). The same image again is answered with where the device got to, so an update can go on after a hiccup.
- **`upd=sig&sig=<signature>`** is the publisher's signature over the statement `sm-fw|<name>|<board>|<version>|<size>|<sha>`: ECDSA P-256, 64 bytes in URL-safe base64 (`arduino/tools/sign_image.py` makes it). The device checks it before any of the image arrives, and makes room for it: `upd=ok&have=0`, or `upd=no&why=sig` (or `size`, for an image that won't fit beside the running one).
- **A chunk** isn't a message: it's a radio packet of `0x01`, where the piece goes (4 bytes, least significant first), then up to 240 bytes of the image. A message never starts with `0x01`, so a device tells them apart by the first byte. The hub sends them as they are (`chunk`, [HUB.md](HUB.md#requests)), unsigned: the whole image is checked instead.
- **`upd=have&have=<bytes>`** comes every 16 chunks, and at any chunk out of order (a lost one, or one sent again): the page goes on from there. A device takes only the next chunk in order.
- **`upd=done`** comes once every byte is in, its SHA-256 is the one signed, and the chip has been told to start on it; the device restarts a moment later. The last chunk is checked before it's written, so an image that isn't the one signed is never complete: `upd=no&why=hash`, and nothing changes.
- **Whom a device takes them from:** a paired device only from its own hub, signed and fresh like any setup message; a device in no room from any hub, so a fresh bulb can be brought up to date before it's added, though only its own hub can ask for an older version.
- **The new image's first start** is on probation on the ESP32: if it doesn't run 30 seconds with the radio started (it crashes, or hangs), the chip goes back to the image before. The ESP8266 can't keep the old image, so a KAUF bulb's way back from a bad one is its rescue mode.
- **While it comes in,** the device shows it: a bulb glows from dark blue to bright cyan, and a strip also fills its length.

## Tested to death

`message.mjs` is the most-tested file in the SDK:

- **A table of vectors,** [`docs/test-vectors/messages.json`](test-vectors/README.md): an object, the exact message it must give, or the exact error. Every rule above has at least one passing and one failing case: every reserved key, lists of each kind and of mixed kinds, a one-item list, an empty one, a nested one, and the length boundary at 195 and 196 bytes. The same file drives the Arduino parser's tests, so both sides are held to one definition.
- **Round trips:** `toMessage(fromMessage(message)) === message` for every message `toMessage` can produce. `fromMessage(toMessage(x))` equals `x` normalized: colors lowercased without `#`, booleans as 1/0, numbers rounded, nulls and empty arrays dropped, one-item arrays as single values.
- **Fuzzing** with a seeded random generator (no dependencies): thousands of random objects. Each either encodes to a message that round-trips, or throws one of the two documented errors, never anything else.

## Open questions

- **The message budget.** Realistic messages fit (a full eight-band `stripes` is about 175 of 195), and `toMessage()` refuses any that don't, but a state can be built that's too long: long names, several tags and eight bands with fractional positions reach 300. Options if that bites: larger packets (newer ESP-IDF releases have an ESP-NOW "v2" with much bigger payloads between boards that support it, to be checked), or splitting one state over two messages. Readable keys were chosen over short ones (2026-11-27) because they cost only about 25 characters on a full message.
- **Percentages outside 0–100%** (a band sliding in from off the strip) are refused for now. Allow them if an effect needs it.
- **Events while out of range:** a device keeps up to 8 unacknowledged events. Is that enough, and should the oldest or newest be dropped when it's full?
- **`seq` after a hub swap:** if a device's last applied `seq` came from another browser, is the clock seed enough?
- **Driving channels directly:** an expert override for a device's raw channels (`r`, `g`, `b`, `w`, `ww`, `cw`), for when the automatic mapping isn't what you want. Not in the first version.
- **Should a device report its LED layout** (`rgbw`, `4000k`) as a setting, so a page can show it, or warn when a white can't be shown well?
- **`{}` and replace:** an effect sent to `{}` resets a lock to its default. Is "aim effects at types" enough, or should a filter skip devices that understand none of the keys?
