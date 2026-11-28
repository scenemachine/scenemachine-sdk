# Test vectors

The shared definition of the [message format](../MESSAGE_FORMAT.md): objects, the exact messages they must become, and the exact errors when they can't. The JavaScript SDK is tested against `messages.json` (`js/tests/message.test.mjs`), and the Arduino SDK's message parser is too (`arduino/tests/message_test.py`), so both sides agree on every rule.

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

## For other languages

A parser in another language (the Arduino SDK's C++ one, or yours) passes if it gives every `decode` output and refuses every `decode` error. A device that only receives messages needs only the `decode` cases; one that sends messages too (acks, events, reports) should pass the `encode` cases for the kinds of values it sends.

## Changing the vectors

The vectors are the contract. A change to the format starts here and in [MESSAGE_FORMAT.md](../MESSAGE_FORMAT.md), then the code on both sides. Raise `version` when a change could break an existing device.
