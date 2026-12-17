# Effects

> **Built.** Every effect here, and `off`, runs on devices ([`arduino/src/effects/`](../arduino/src/effects/), a file each) and in the simulator ([`js/effects/`](../js/effects/), their twins), on RGB strips; their speeds and levels are still to be tuned on real strips. The list was settled 2026-11-27, apart from the open points at the end. See the [roadmap](../ROADMAP.md).

An **effect** is what an LED device shows: a still color, a pulse, a flame. Effects run on the device itself, so a flicker never crosses the radio ([ARCHITECTURE.md](ARCHITECTURE.md), decision 7). The page only sends a state, one message, and the device animates it.

The aim is **a short list of powerful effects** that, with a few shared keys, can express almost anything a room needs. Anything more elaborate (a police car, fireworks, a power cut) is a **sequence**: the page sending several states over time ([JS SDK, "A spooky flash"](../js/README.md#walk-through-a-spooky-flash)). Sequences are easy to change and need no firmware update.

## Shared keys

Every effect understands these:

| Key | Meaning | Default |
|---|---|---|
| `effect` | which effect | `off` |
| `color`, `colors` | the main color, or a list of them; a color is `'#rrggbb'` or a white like `'2700K'` ([Color and white](MESSAGE_FORMAT.md#color-and-white)) | the effect's own |
| `accent` | a second color: the background, the low point of a pulse, the cool end of a flame | black |
| `brightness` | 0 to 1, how bright the whole effect is | 1 |
| `speed` | how fast it moves, 0 to 1 (0 still, 1 the fastest that looks good) | the effect's own |
| `fade` | milliseconds to crossfade from what's showing now | 0 |

`speed` and the other levels are 0 to 1, so pages never need to know a device's internal ranges.

## The list

Seven effects so far, plus `off`. The list can grow ([Adding an effect](#adding-an-effect)).

### solid

One color across the whole device. Still. Built; white if there's no `color`.

```js
{ effect: 'solid', color: '#ff3300' }
{ effect: 'solid', color: '2700K', brightness: 0.2, fade: 2000 }   // a slow warm dim
```

### stripes

Bands of color along a strip. With `blend` they soften into a gradient; with `scroll` they move. One effect covers today's `stripes`, `gradient` and the old `aura`, plus motion nothing has today: chases, a spinning police light, a band growing from the center. Built.

| Key | Meaning | Default |
|---|---|---|
| `colors` | the bands' colors, up to 8 | one band, `color` (white) |
| `starts` | where each band starts, as percentages or pixels ([Positions on a strip](MESSAGE_FORMAT.md#positions-on-a-strip)) | evenly spaced |
| `blend` | 0 hard edges; 1 each band shades smoothly into the next | 0 |
| `scroll` | how fast the pattern moves, −1 to 1: + toward the end, − back, 0 still; at 1, two strip lengths a second | 0 |

How the bands fall on the pixels, on short strips too:

- **A pixel takes the band its middle is in.** Starts aren't rounded to pixels first, so the odd pixel lands in the middle: 5 even bands on 9 pixels are 2, 2, 1, 2 and 2 wide. With more bands than pixels, the colors shown are spread evenly: 5 bands on 3 pixels show the 1st, 3rd and 5th.
- **With `blend: 1`, colors mix in straight lines** between one point for each band. Without `scroll` the first color sits on the first pixel and the last on the last, so two colors are an end-to-end gradient, and 5 even colors on 9 pixels are pure on pixels 0, 2, 4, 6 and 8. Between 0 and 1, each mix squeezes toward the hard edge.
- **Scrolling, the pattern wraps round**, so the last band runs into the first.
- **Odd cases:** a band starting at the same place as a later one never shows; nor does one at `100%`, the very end. A list item that isn't a color is black; a start that isn't a position is pixel 0.

```js
{ effect: 'stripes', colors: ['#ff0000', '#0000ff'] }                       // half red, half blue
{ effect: 'stripes', colors: ['#ff0000', '#0000ff'], blend: 1 }             // a red-to-blue gradient
{ effect: 'stripes', colors: ['#ff0000', '#0000ff'], scroll: 0.8 }          // police lights, spinning
{ effect: 'stripes', colors: ['#000000', '#ff3300', '#000000'],
  starts: ['0%', '45%', '55%'] }                                            // a band at the center
{ effect: 'stripes', colors: ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff'],
  blend: 1, scroll: 0.1 }                                                   // a slow rainbow
```

### throb

The whole device breathes: `color` dims and brightens again, with a little of `accent` mixed in throughout. Built.

| Key | Meaning | Default |
|---|---|---|
| `color` | the color at its brightest | `#ff4500`, orange-red |
| `speed` | how fast it breathes | 0.11, slow |
| `depth` | how far it dims: 0 barely moves, 1 dips to black | 0.314 |

```js
{ effect: 'throb', color: '#ff3300' }                                       // a candle breathing
{ effect: 'throb', color: '#000033', depth: 1, speed: 0.1 }                 // a slow dark throb
```

Today's throb also drifts with a second, steady wave, so even `speed: 0` moves a little; tuning will settle whether to keep it.

### flame

Moving, organic noise between `accent` (cool) and `color` (hot), with the hottest parts glowing toward white. Flames in red and orange; with blues it reads as water, with greens as something toxic. Built.

| Key | Meaning | Default |
|---|---|---|
| `color`, `accent` | the hot and the cool end | `#ff7814` and `#0a0000` |
| `speed` | how fast it rolls | 0.1 |
| `scale` | the size of the flames: 0 one big glow, 1 small, busy flickers | 0.25 |
| `intensity` | how hot it burns at the top | 0.862 |

```js
{ effect: 'flame' }                                                         // fire
{ effect: 'flame', color: '#44ff00', accent: '#031100' }                    // toxic green
{ effect: 'flame', color: '#66ccff', accent: '#000022', speed: 0.2 }        // slow water
```

### lightning

Random bursts of light on random parts of the strip, over `accent`. White is lightning; a palette of colors is fireworks. Built: the old firmware's look (each flash a random run of the strip, at full or half brightness, a little longer than the last, with a dark beat between), but worked out from the time.

| Key | Meaning | Default |
|---|---|---|
| `colors` | the colors flashes pick from, up to 8 | `color`, white |
| `rate` | how often bursts come, 0 to 1: at 1, one after another (a burst every 1.5 s); at 0, one every 15 s | 1, a steady storm |
| `burst` | flashes per burst, 1 to 30 | 6 to 18, at random |

The first burst begins the moment the state arrives; later ones at a random moment in their turn.

```js
{ effect: 'lightning' }                                                         // a lightning storm
{ effect: 'lightning', colors: ['#ff0000', '#00ff00', '#0000ff', '#ffff00'] }   // fireworks
```

Flash runs until the next state. For a single strike, the page sends `lightning`, waits, then sends what comes after.

### strobe

Even, regular flashes of `color` (white) over `accent` (black), on a beat: a club strobe, an alarm, a warning light. Where `lightning` is random, `strobe` is steady. Built.

| Key | Meaning | Default |
|---|---|---|
| `rate` | how fast it flashes, 0 to 1: rate × 10 flashes a second, so 0.3 is 3 a second and 1 is 10; 0 never flashes | 0.25, 2.5 a second |
| `duty` | how much of each beat is lit, 0 to 1: short sharp flashes or long blinks | 0.1 |

```js
{ effect: 'strobe' }                                                        // a white strobe
{ effect: 'strobe', color: '#ff0000', rate: 0.2, duty: 0.5 }                // a red alarm, blinking
```

**Mind photosensitive guests.** Flashing faster than about 3 times a second can trigger seizures in people with photosensitive epilepsy. Venues using a fast strobe should warn guests beforehand, as haunts do. That's a `rate` above 0.3; the default, 0.25, stays below it.

### sparkle

Soft twinkles over `accent`, with now and then a comet running along the strip. Starry skies, magic, fairy lights. Built: the old firmware's twinkles and comets, worked out from the time.

| Key | Meaning | Default |
|---|---|---|
| `color`, `accent` | the sparkles, and the sky behind them | `#ffdcb4` and `#040108` |
| `density` | 0 to 1: the chance a pixel sparkles in each 1.2 s (each fades over about that long) | 0.1 |
| `comets` | 0 to 1: the chance of a comet in each 4 s | 0.5 |

```js
{ effect: 'sparkle', color: '#ffdcb4', accent: '#040108' }                  // a starry night
```

## How they run

What the built effects do, on a device and in the simulator alike:

- **Every pixel is a function of the time.** A pixel's color comes from the state and how long it has been showing, and nothing else: no memory from one frame to the next. So the same moment always looks the same, whether a strip draws it at 30 frames a second, the simulator at 60, or a test asks for one frame, and the device and simulator are checked against the same frames ([`docs/test-vectors/effects.json`](test-vectors/README.md#effectsjson)). Effects that look random (`lightning`, `sparkle`) take it from the time too: time is cut into slots, and each slot's flashes and twinkles come from a hash of its number (`random3()`), the same on a strip and in the simulator.
- **A fade is a new layer.** A state with `fade` blends in over what's showing, and both keep moving: a flame fading to black keeps flickering as it dims. A state arriving mid-fade blends in over the half-done fade, so nothing jumps. Up to 3 layers run at once; a fourth drops the oldest, which snaps away.
- **A repeat changes nothing.** A new state that looks just like the one showing (only `fade` differs, say) doesn't restart it, so a throb doesn't skip when the same button is pressed twice.
- **Levels are 0 to 1, read exactly.** A level arrives with at most 3 decimals, and becomes a byte: `brightness: 0.5` is 128 of 255. Past 0 or 1 is held there. `fade` is held to 60 seconds.
- **The patterns are today's.** `throb` and `flame` are the old candle firmware's, unchanged, on FastLED's 8-bit math, copied into the library so a sketch doesn't need FastLED. Each 0-to-1 level maps onto the old byte range, so the defaults look exactly as they did. `lightning` and `sparkle` keep the old look, rebuilt so nothing is remembered between frames; the old `stripes` and `gradient` are one `stripes`.
- **Whites are mixed from red, green and blue** on an RGB strip: `2700K` is `ffa656`, from a table every 500 K, blended between. RGBW strips come later.

## Adding an effect

The list is meant to stay short, so a new effect should be something no sequence of these can do. When one is worth it, it's one file in each language: [`arduino/src/effects/`](../arduino/src/effects/) for devices and its twin in [`js/effects/`](../js/effects/) for the simulator, each two functions, one reading its settings and one drawing a pixel. The steps are at the top of [`SceneMachineEffects.cpp`](../arduino/src/SceneMachineEffects.cpp), beside the list. Then it gets a section here, with its keys and defaults, a line in [On a single light](#on-a-single-light), and an entry in [`js/lighteffects.mjs`](../js/lighteffects.mjs), the same keys as data, which a test holds to the simulator.

## The list as data

`LIGHT_EFFECTS`, exported from the SDK, is this page's list as data, for a page that builds a form: each effect's name and label, and each key's kind (`color`, `colors`, `number` or `positions`), label, default and range, with `warnAbove` on strobe's `rate`. `LIGHT_KEYS` holds the keys every effect takes, `brightness` and `fade`. The labels are English defaults a page may replace. A test draws each effect with every default given in full and with it left out, and they must match, so the data can't drift from what a device does ([js/README.md](../js/README.md#effects-as-data)).

## On a single light

A bulb, a lamp or a one-LED candle has one light, not a strip. Every effect has a one-light version, so a page can send the same state to every light in the room:

| Effect | On a strip | On one light |
|---|---|---|
| `solid` | one color | one color |
| `stripes` | bands of color | the first color; with `scroll`, it shifts slowly through the colors (blended with `blend`) |
| `throb` | breathes | breathes |
| `flame` | rolling fire | a candle's flicker |
| `lightning` | flashes on random parts of the strip | random flashes |
| `strobe` | even flashes | even flashes |
| `sparkle` | twinkles and comets | a gentle twinkle |

Other brands' bulbs get the same through their plugins, as closely as they can (a Govee bulb's flicker is streamed from the page; see [Writing a plugin](../js/README.md#writing-a-plugin)).

## Retired: these become sequences

What today's firmware and the old site do, and how each is expressed in the new list:

| Today | Where | In the new list |
|---|---|---|
| `setcolor` | room controller | `solid` with `fade` |
| `gradient` | candle | `stripes` with `blend: 1` |
| `stripes` (`s1`...`s8`, `c1`...`c8`) | candle | `stripes` with `colors` and `starts` |
| `aura` | room controller, one game | `stripes`, faded in from black (`fade: 4000`) |
| `throb` | candle | `throb`, kept, with 0–1 levels and `depth` |
| `lightning` | candle, room controller | `lightning`, kept, with `rate` and `burst` |
| `flames` | candle, room controller | `flame`, now singular |
| `sparkles` | candle | `sparkle`, now singular |
| an even, regular blink (nothing today) | | `strobe` |
| police | site, room controller | `stripes` with `scroll`, or alternating `solid` on two tags |
| fireworks | site, room controller | `lightning` with a palette, plus fog and sound, as a sequence |
| firebomb | site, room controller | `lightning`, then `flame`, then a slow fade to black |
| power cut | site, room controller | a dim `solid`, a short `lightning`, then black |
| car crash, black flames, the Ark scenes | site | sequences of `throb`, `lightning`, `flame`, `solid` and `stripes` |
| center eye (a growing band) | site | `stripes` with changing `starts` and `fade`, or a future `grow` |

## Notes from today's firmware

Worth carrying over, or fixing, in the Arduino SDK:

- **Crossfades already work** (`fade`): the old and new effects both keep running while one blends into the other. A new state arriving mid-fade restarts from the old effect rather than from what's showing, which can jump. Fixed in the SDK: [fades are layers](#how-they-run).
- **`brightness` is ignored today.** The old site sends it; neither firmware reads it. The SDK reads it.
- **Levels wrap around:** today's values are 0–255 bytes, so `intensity: 300` becomes 44. Fixed in the SDK: levels are 0 to 1, and held there.
- **Unknown effects are silently ignored** (the old site sends `fire` once, which doesn't exist). A device should report them instead, in its status. The SDK notes them on Serial so far, and the simulator raises an `error` event.
- **Frame rate:** the newer candle caps drawing at 30 frames a second, so the radio isn't starved. Kept.

## Settled

- **The list** (2026-11-27): the six proposed, plus `strobe`.
- **One `stripes`** (2026-11-27) covers bands, gradients (`blend`) and motion (`scroll`), rather than separate `gradient` and `chase` effects.
- **Speeds and levels are 0 to 1, for now** (2026-11-27), including `strobe`'s `rate` and `stripes`' `scroll` (−1 to 1). To be tuned on real hardware.
- **Names** (2026-11-27): today's, made singular: `solid`, `stripes`, `throb`, `flame`, `lightning`, `strobe`, `sparkle`. ("Lightning" says exactly what it is.)
- **Keys in a message are the keys themselves** (2026-11-27): `blend`, `scroll`, `depth`, `rate`, `duty`, `burst`, `density`, `comets` go into a message as written, like every other key ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#the-rules-of-tomessage)).
- **Every effect works on a single light** (2026-11-27); see [On a single light](#on-a-single-light).
- **Every pixel is a function of the time; fades are layers, up to 3; FastLED's math is copied, not depended on; the simulator matches a device pixel for pixel** (2026-11-27): see [How they run](#how-they-run).
- **Effects loop until the next state** (2026-11-27). Stopping, and what comes after, is up to the page: a single strike is `lightning`, `sm.sleep()`, then the next state.
- **Bands on short strips** (2026-11-28): a pixel takes the band its middle is in, and blends run anchor to anchor, the ends on the end pixels; see [stripes](#stripes).
- **Strobe's `rate`** (2026-11-28): rate × 10 flashes a second, default 0.25.

## To discuss

- **Every strip flashes alike.** Lightning and sparkle are random-looking but the same on every device given the same state at the same moment, since the "random" comes from the time alone. Strips side by side flash in step, which may look staged. Mixing in something of each device's own (its MAC, or a `seed` key) would set them apart, at the cost of the simulator needing the same.

- **Tuning the 0-to-1 scales:** what `speed`, `rate` and `scroll` mean on real strips, set by eye on real hardware and then written down, so every device agrees. Real units (flashes per second, breaths per minute) stay an option if 0 to 1 proves too vague, for strobe safety or syncing to music.

## Later

- **`duration`:** a key on any effect after which the device returns to its previous state by itself (`{ effect: 'lightning', duration: 600 }`). Handy for one-shots, but the device would have to remember what came before, and a refresh arriving mid-way would need rules. Worth exploring once the basics run.
