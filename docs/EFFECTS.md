# Effects

> **Design: not built yet.** The standard LED effects, settled 2026-11-27 apart from the open points at the end. See the [roadmap](../ROADMAP.md).

An **effect** is what an LED device shows: a still color, a pulse, a flame. Effects run on the device itself, so a flicker never crosses the radio ([ARCHITECTURE.md](ARCHITECTURE.md), decision 7). The page only sends a state, one line, and the device animates it.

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

Seven effects, plus `off`.

### solid

One color across the whole device. Still.

```js
{ effect: 'solid', color: '#ff3300' }
{ effect: 'solid', color: '2700K', brightness: 0.2, fade: 2000 }   // a slow warm dim
```

### stripes

Bands of color along a strip. With `blend` they soften into a gradient; with `scroll` they move. One effect covers today's `stripes`, `gradient` and the old `aura`, plus motion nothing has today: chases, a spinning police light, a band growing from the center.

| Key | Meaning | Default |
|---|---|---|
| `colors` | the bands' colors | one band, `color` |
| `starts` | where each band starts, as percentages or pixels ([Positions on a strip](MESSAGE_FORMAT.md#positions-on-a-strip)) | evenly spaced |
| `blend` | 0 hard edges; 1 each band shades smoothly into the next | 0 |
| `scroll` | how fast the pattern moves, −1 to 1: + toward the end, − back, 0 still | 0 |

```js
{ effect: 'stripes', colors: ['#ff0000', '#0000ff'] }                       // half red, half blue
{ effect: 'stripes', colors: ['#ff0000', '#0000ff'], blend: 1 }             // a red-to-blue gradient
{ effect: 'stripes', colors: ['#ff0000', '#0000ff'], scroll: 0.8 }          // police lights, spinning
{ effect: 'stripes', colors: ['#000000', '#ff3300', '#000000'],
  starts: ['0%', '45%', '55%'] }                                            // a band at the center
```

### throb

The whole device breathes between `color` and `accent`.

| Key | Meaning | Default |
|---|---|---|
| `speed` | how fast it breathes | slow |
| `depth` | 0 barely moves, 1 goes all the way to `accent` | 0.3 |

```js
{ effect: 'throb', color: '#ff3300' }                                       // a candle breathing
{ effect: 'throb', color: '#000033', accent: '#000000', depth: 1, speed: 0.1 } // a slow dark throb
```

### flame

Moving, organic noise between `accent` (cool) and `color` (hot), with the hottest parts glowing toward white. Flames in red and orange; with blues it reads as water, with greens as something toxic.

| Key | Meaning | Default |
|---|---|---|
| `scale` | the size of the flames: small flickers to big rolling shapes | medium |
| `intensity` | how hot it burns at the top | 0.85 |

```js
{ effect: 'flame' }                                                         // fire
{ effect: 'flame', color: '#44ff00', accent: '#031100' }                    // toxic green
{ effect: 'flame', color: '#66ccff', accent: '#000022', speed: 0.2 }        // slow water
```

### lightning

Random bursts of light on random parts of the strip, over `accent`. White is lightning; a palette of colors is fireworks.

| Key | Meaning | Default |
|---|---|---|
| `colors` | the colors flashes pick from | white |
| `rate` | how often bursts come, 0 to 1 | steady storm |
| `burst` | flashes per burst | 6 to 18 |

```js
{ effect: 'lightning' }                                                         // a lightning storm
{ effect: 'lightning', colors: ['#ff0000', '#00ff00', '#0000ff', '#ffff00'] }   // fireworks
```

Flash runs until the next state. For a single strike, the page sends `lightning`, waits, then sends what comes after.

### strobe

Even, regular flashes of `color` over `accent`, on a beat: a club strobe, an alarm, a warning light. Where `lightning` is random, `strobe` is steady.

| Key | Meaning | Default |
|---|---|---|
| `rate` | how fast it flashes, 0 to 1 | 0.5 |
| `duty` | how much of each beat is lit, 0 to 1: short sharp flashes or long blinks | 0.1 |

```js
{ effect: 'strobe' }                                                        // a white strobe
{ effect: 'strobe', color: '#ff0000', rate: 0.3, duty: 0.5 }                // a red alarm, blinking
```

**Mind photosensitive guests.** Flashing faster than about 3 times a second can trigger seizures in people with photosensitive epilepsy. Venues using a fast strobe should warn guests beforehand, as haunts do. Whatever `rate` turns out to mean in flashes per second, the default stays below that, and the effect's documentation will say where 3 a second falls.

### sparkle

Soft twinkles over `accent`, with now and then a comet running along the strip. Starry skies, magic, fairy lights.

| Key | Meaning | Default |
|---|---|---|
| `density` | how many sparkles at once | a few |
| `comets` | 0 none, 1 often | rare |

```js
{ effect: 'sparkle', color: '#ffdcb4', accent: '#040108' }                  // a starry night
```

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

- **Crossfades already work** (`fade`): the old and new effects both keep running while one blends into the other. A new state arriving mid-fade restarts from the old effect rather than from what's showing, which can jump. Start from what's on the LEDs instead.
- **`brightness` is ignored today.** The old site sends it; neither firmware reads it.
- **Levels wrap around:** today's values are 0–255 bytes, so `intensity: 300` becomes 44. Going to 0–1 fixes that.
- **Unknown effects are silently ignored** (the old site sends `fire` once, which doesn't exist). A device should report them instead, in its status.
- **Frame rate:** the newer candle caps drawing at 30 frames a second, so the radio isn't starved. Keep it.

## Settled

- **The list** (2026-11-27): the six proposed, plus `strobe`.
- **One `stripes`** (2026-11-27) covers bands, gradients (`blend`) and motion (`scroll`), rather than separate `gradient` and `chase` effects.
- **Speeds and levels are 0 to 1, for now** (2026-11-27), including `strobe`'s `rate` and `stripes`' `scroll` (−1 to 1). To be tuned on real hardware.
- **Names** (2026-11-27): today's, made singular: `solid`, `stripes`, `throb`, `flame`, `lightning`, `strobe`, `sparkle`. ("Lightning" says exactly what it is.)
- **Keys in a message are the keys themselves** (2026-11-27): `blend`, `scroll`, `depth`, `rate`, `duty`, `burst`, `density`, `comets` go into a message as written, like every other key ([MESSAGE_FORMAT.md](MESSAGE_FORMAT.md#the-rules-of-tomessage)).
- **Every effect works on a single light** (2026-11-27); see [On a single light](#on-a-single-light).
- **Effects loop until the next state** (2026-11-27). Stopping, and what comes after, is up to the page: a single strike is `lightning`, `sm.sleep()`, then the next state.

## To discuss

- **Tuning the 0-to-1 scales:** what `speed`, `rate` and `scroll` mean on real strips, set by eye on real hardware and then written down, so every device agrees. Real units (flashes per second, breaths per minute) stay an option if 0 to 1 proves too vague, for strobe safety or syncing to music.

## Later

- **`duration`:** a key on any effect after which the device returns to its previous state by itself (`{ effect: 'lightning', duration: 600 }`). Handy for one-shots, but the device would have to remember what came before, and a refresh arriving mid-way would need rules. Worth exploring once the basics run.
