# The wire format

> **Design: not built yet.** See the [roadmap](../ROADMAP.md).

The messages our devices receive: one short line of text each, the same whether it arrives by ESP-NOW radio, a USB cable or a plain serial wire ([ARCHITECTURE.md](ARCHITECTURE.md), decision 4). This is the contract between the [JavaScript SDK](../js/README.md) and every device, ours and anyone's built with the [Arduino SDK](../arduino/README.md). Other brands' devices (Govee, KAUF) speak their own protocols through their plugins and never see these lines.

## JSON in, lines out

**In JavaScript you only ever work with objects.** Filters, props and replies are plain objects, and no page or plugin builds a line by hand. Lines are made and read in one place, `js/internal/wire.mjs`, by two small pure functions:

```js
toWire({ seq, filter, props, ack })  // -> 'seq=1042&to=tag:odd&c=ff3300&e=flame&f=200'
fromWire(line)                       // -> { seq: 1042, to: 'tag:odd', props: { c: 'ff3300', e: 'flame', f: 200 } }
```

They are kept deliberately dumb: no escaping, no guessing, a fixed order. Two things keep lines short: common keys have short wire names, and lists are sent as one comma-separated value. Anything they can't encode exactly, they refuse with an error rather than send something a device might misread.

## Examples

| JS | On the wire |
|---|---|
| `set({ tags: ['odd'] }, { effect: 'flame', color: '#FF3300', fade: 200 })` | `seq=1042&to=tag:odd&c=ff3300&e=flame&f=200` |
| `set({ type: 'strip', tags: ['over', 'odd'] }, { effect: 'throb', speed: 0.6 })` | `seq=1043&to=type:strip+tag:odd,over&e=throb&sp=0.6` |
| `set({}, { effect: 'off' })` | `seq=1044&e=off` |
| `setConfirmed({ name: 'vault-lock' }, { locked: false })` | `seq=1045&to=name:vault-lock&ack=1&locked=0` |
| `set({ name: 'fog' }, { on: true, level: 0.33333 })` | `seq=1046&to=name:fog&level=0.333&on=1` |
| `set({ tags: ['under'] }, { effect: 'aura', colors: ['#ffff00', '#ff0080', '#00ffcc'], starts: ['0%', '40%', '75%'] })` | `seq=1047&to=tag:under&c=ffff00,ff0080,00ffcc&e=aura&s=0%,40%,75%` |
| `set({ name: 'over-03' }, { effect: 'solid', color: '#ff0000', glow: 2 })` (`glow` isn't in the table) | `seq=1048&to=name:over-03&c=ff0000&e=solid&glow=2` |
| a device's reply | `ack=1045&name=vault-lock` → `{ ack: 1045, name: 'vault-lock' }` |

## The rules of toWire()

- **`seq`** is a 32-bit number the SDK assigns (never the caller), seeded from the clock at start so it still grows after a page reload. A device applies a line only if its `seq` is newer than the last one it applied ([JS SDK, "Why lost packets don't matter"](../js/README.md#why-lost-packets-dont-matter)).
- **Order is fixed:** `seq`, then `to`, then `ack`, then the props in alphabetical order of their wire keys. The same object always gives the same line, byte for byte.
- **Short wire keys** come from one table, shared by every effect and device. In JS you write the readable name; on the wire it's the short one:

  | JS | Wire | | JS | Wire |
  |---|---|---|---|---|
  | `effect` | `e` | | `brightness` | `b` |
  | `color`, `colors` | `c` | | `speed` | `sp` |
  | `accent` | `a` | | `intensity` | `i` |
  | `start`, `starts` | `s` | | `scale` | `sc` |
  | `stop`, `stops` | `st` | | `fade` | `f` |

  A key that isn't in the table goes out as written (`locked`, `glow`), so custom devices need nothing added. Two props that end up with the same wire key (`color` and `colors`, or `c` and `color`) are a `TypeError`. The table is part of the contract: it lives in `wire.mjs` and in the test vectors, and it only ever grows, so an existing short key never changes meaning. A singular and its plural share a key because a device treats a single value as a one-item list.
- **The filter becomes `to`.** Its parts come in the order `name`, `type`, `tag`, joined by `+` (all must match). `tags` is always an array; it's sorted and joined by `,` (all must match). `{}` gives no `to` at all, meaning every device. Any other field, an empty `tags`, or `tags` given as a string (`'over,odd'`) is a `TypeError`.
- **Keys** are letters and digits, starting with a letter, at most 12 characters (`effect`, `glow`, `colorTemp`). `seq`, `to` and `ack` are reserved.
- **Values**, the only kinds allowed:
  - **Colors:** a string `#rrggbb` (any case) is sent as lowercase `rrggbb`.
  - **Booleans:** sent as `1` or `0`.
  - **Percentages:** a string of a number and `%`, from `'0%'` to `'100%'`, is sent with its number in canonical form, rounded to 2 decimal places (`'50%'`, `'33.33%'`, `'12.5%'`). The device turns it into a position on itself; see [Positions on a strip](#positions-on-a-strip). `'150%'`, `'-5%'`, `'50 %'` and `'%'` are errors.
  - **Numbers:** finite, rounded to 3 decimal places, written without exponents, trailing zeros or `-0` (`0.6`, `200`, `-1.25`).
  - **Strings:** letters, digits, `.`, `_` and `-` only, and not empty (`flame`, `over-03`). Nothing that could be read as a separator (`& = + , :`), no spaces, and no non-ASCII characters.
  - **Lists:** an array of the values above, sent comma-separated, in the order given (`['#ffff00', '#ff0080']` → `ffff00,ff0080`; `['0%', 40]` → `0%,40`). Elements can be of mixed kinds. There are no nested arrays, no `null` elements and no empty strings. An empty array is left out, like `null`. A one-item list is sent exactly like a single value (`['50%']` → `50%`). Unlike tags in `to`, prop lists are never sorted, because their order is the meaning.
  - **`null` or `undefined`:** the prop is left out, so the device uses its default.
  - **Anything else** is a `TypeError` naming the key: an object, a nested array, `NaN`, a space.
- **Names and tags follow the string rule**, and `addDevice()` and `updateDevice()` check them the same way, so a name that can't be addressed can't exist.
- **Length:** the whole line must fit one ESP-NOW payload, 195 bytes today; since every character is ASCII, that's 195 characters. One byte over is a `RangeError` that quotes the line. Nothing is ever truncated.

## The rules of fromWire()

It splits on `&` and then on the first `=`. A value containing `,` becomes an array, split on the commas. Each value or element that is a canonical number (the form `toWire` writes) becomes a number, and everything else stays a string, percentages included (`'50%'`).

Keys stay as they are on the wire (`c`, not `color`): `fromWire()` reads device replies, which use wire keys anyway. A one-item list comes back as a single value, which is why a device must accept both. It never guesses colors or booleans: the device and the plugin know what their keys mean. A malformed line (an empty key, a duplicate key, a part without `=`) is a `TypeError`.

## Positions on a strip

Some effects take points along a strip: where each color band starts in an `aura`, where a `stripes` pattern begins and ends. A number would be a pixel index, but every strip has its own length, and the page shouldn't have to know it. So **a position can be a percentage of the strip**, and each device works out its own pixels:

```js
// two bands, each half of whatever strip gets it: 60 LEDs or 300
sm.set({ type: 'strip' }, {
  effect: 'aura',
  colors: ['#ffff00', '#ff0080'],
  starts: ['0%', '50%'],
});
// on the wire: …&c=ffff00,ff0080&e=aura&s=0%,50%
```

- **Either form, per value.** A plain number is still an absolute pixel (`30`); a percentage is relative (`'50%'`). The device can tell them apart by the `%`, so one list can hold both (`starts: ['0%', 30]`). Use pixels only when you know the strip.
- **How a device turns it into a pixel:** `index = floor(percent × numLeds / 100)`, so `0%` is the first LED and `100%` is one past the last, the end of the strip. Ranges are half-open (from the start up to, but not including, the end), so `0%–50%` and `50%–100%` tile a strip with no LED in both and none left out, whether it has an odd or an even number.
- **Bands are parallel lists:** `colors[i]` starts at `starts[i]`. If one list is shorter, the effect uses as many bands as the shorter list has.
- **Length:** each band costs about 11 characters (`ff0080,` plus `50%,`), so a whole six-band aura with `seq`, `to` and `e` is 97 of the 195 characters allowed, against 183 with long keys and one prop per band.

## Other lines

Besides states, our devices take a few lines of their own: `who` (answer with id, kind, board, firmware and pairing), pairing and unpairing (store or forget name, type, tags and hub id), `blink`, and firmware chunks. They follow the same rules; their exact keys are settled with pairing and updates ([roadmap](../ROADMAP.md), milestones 6 and 8). A device's replies use the same format: `ack=1045&name=vault-lock`.

## Tested to death

`wire.mjs` is the most-tested file in the SDK:

- **A table of vectors,** `docs/test-vectors/wire.json`: an object, the exact line it must give, or the exact error. Every rule above has at least one passing and one failing case: every short key, every collision, lists of each kind and of mixed kinds, a one-item list, an empty one, a nested one, and the length boundary at 195 and 196 bytes. The same file drives the Arduino parser's tests, so both sides are held to one definition.
- **Round trips:** `toWire(fromWire(line)) === line` for every line `toWire` can produce. `fromWire(toWire(x))` equals `x` normalized: short keys, colors lowercased without `#`, booleans as 1/0, numbers rounded, nulls and empty arrays dropped, one-item arrays as single values.
- **Fuzzing** with a seeded random generator (no dependencies): thousands of random objects. Each either encodes to a line that round-trips, or throws one of the two documented errors, never anything else.

## Open questions

- **The line budget:** with short keys and lists, a six-band aura is 97 of 195 characters. Watch the richest effects anyway; the fallback is two packets.
- **The short-key table's first entries:** settle them from the existing effects (solid, throb, gradient, stripes, lightning, flames, sparkles, aura) before anything ships, since a short key can never be reused.
- **Percentages outside 0–100%** (a band sliding in from off the strip) are refused for now. Allow them if an effect needs it.
- **`seq` after a hub swap:** if a device's last applied `seq` came from another browser, is the clock seed enough?
- **`{}` and replace:** an effect sent to `{}` resets a lock to its default. Is "aim effects at types" enough, or should a filter skip devices that understand none of the props?
