# Test vectors

Tables both SDKs are tested against, so the JavaScript and the Arduino sides agree exactly:

- **`messages.json`:** the [message format](../MESSAGE_FORMAT.md): objects, the exact messages they must become, and the exact errors when they can't. Tested by `js/tests/message.test.mjs` and `arduino/tests/message_test.py`.
- **`effects.json`:** the [effects](../EFFECTS.md): states arriving at set times, and the exact pixels of each frame. Tested by `js/tests/effects.test.mjs` (the simulator) and `arduino/tests/effects_test.py` (devices).
- **`names.json`:** the words of every board's [nickname](../MESSAGE_FORMAT.md#nicknames), 256 in each of three lists, in order, and some MACs with the nickname each must give. Tested by `js/tests/names.test.mjs` and `arduino/tests/names_test.py`. A word's place is its meaning, so a word is never moved or changed, or boards out there would change their names.

## messages.json

```json
{
  "version": 1,
  "maxMessage": 195,
  "encode": [
    { "name": "...", "input": { "seq": 1044, "effect": "off" }, "message": "seq=1044&effect=off" },
    { "name": "...", "input": { "x": "a b" }, "error": "TypeError" }
  ],
  "decode": [
    { "name": "...", "message": "ack=1045&name=vault-lock", "output": { "ack": 1045, "name": "vault-lock" } },
    { "name": "...", "message": "x=1&x=2", "error": "TypeError" }
  ]
}
```

- **`encode`:** a flat object (`input`) and either the message it must give (`message`) or the error it must raise (`error`: `TypeError` for a key or value the format can't express, `RangeError` for a message over `maxMessage` bytes).
- **`decode`:** a message and either the flat object it must give (`output`) or the error.
- Inputs are flat: the filter appears as `toName`, `toType` and `toTags`, as in a message. Plain JSON only (strings, numbers, booleans, null, arrays, objects), so any language can read the file. Cases JSON can't express (`NaN`, `undefined`) are tested in each language's own tests.
- Every passing `encode` case is also checked to round-trip: decoding its message and encoding the result gives the same message.

## effects.json

```json
{
  "about": "...",
  "math": { "sin8_C": [128, 131, ...], "scale8": [[0, 0, 0], ...], ... },
  "cases": [
    {
      "about": "fade: red to blue over a second",
      "pixels": 2,
      "steps": [
        {"at": 0, "state": "effect=solid&color=ff0000", "known": true},
        {"at": 1000, "state": "effect=solid&color=0000ff&fade=1000", "known": true},
        {"frame": 1500, "pixels": ["80007f", "80007f"]}
      ]
    }
  ]
}
```

- **`cases`:** a strip `pixels` long, and its `steps` in order. A state step is a message arriving at time `at`, in milliseconds on a clock like `millis()`, and whether the effect it names is `known`. A frame step is every pixel's color at time `frame`, as `rrggbb`. Times can wrap past 4294967295, as a board's clock does.
- **`math`:** a sample of every math function's answers (`[inputs..., answer]`), so a port's math can be checked one function at a time, not only through frames. `hash32` and `random3` are there too: lightning and sparkle are only the same everywhere if those are.
- **Unlike `messages.json`, it's generated.** The frames are what the Arduino effects draw (`python3 arduino/tests/effects_test.py --write`), reviewed by eye and on hardware before committing: the table guards against drift and accidents, while how an effect should look is decided by looking at it.

## For other languages

A parser in another language (the Arduino SDK's C++ one, or yours) passes if it gives every `decode` output and refuses every `decode` error. A device that only receives messages needs only the `decode` cases; one that sends messages too (acks, events, reports) should pass the `encode` cases for the kinds of values it sends.

## Changing the vectors

For `effects.json`, change the effect on both sides, run `--write`, and read the diff: every frame that changed should be one you meant to change.

For `messages.json`, the vectors are the contract. A change to the format starts here and in [MESSAGE_FORMAT.md](../MESSAGE_FORMAT.md), then the code on both sides. Raise `version` when a change could break an existing device.
