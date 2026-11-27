# Test vectors

The shared definition of the [wire format](../WIREFORMAT.md): objects, the exact lines they must become, and the exact errors when they can't. The JavaScript SDK is tested against `wire.json` (`js/tests/wire.test.mjs`), and the Arduino SDK's line parser is too (`arduino/tests/line_test.py`), so both sides agree on every rule.

## wire.json

```json
{
  "version": 1,
  "maxLine": 195,
  "encode": [
    { "name": "...", "input": { "seq": 1044, "effect": "off" }, "line": "seq=1044&effect=off" },
    { "name": "...", "input": { "x": "a b" }, "error": "TypeError" }
  ],
  "decode": [
    { "name": "...", "line": "ack=1045&name=vault-lock", "output": { "ack": 1045, "name": "vault-lock" } },
    { "name": "...", "line": "x=1&x=2", "error": "TypeError" }
  ]
}
```

- **`encode`:** a flat object (`input`) and either the line it must give (`line`) or the error it must raise (`error`: `TypeError` for a key or value the format can't express, `RangeError` for a line over `maxLine` bytes).
- **`decode`:** a line and either the flat object it must give (`output`) or the error.
- Inputs are flat: the filter appears as `toName`, `toType` and `toTags`, as on the wire. Plain JSON only (strings, numbers, booleans, null, arrays, objects), so any language can read the file. Cases JSON can't express (`NaN`, `undefined`) are tested in each language's own tests.
- Every passing `encode` case is also checked to round-trip: decoding its line and encoding the result gives the same line.

## For other languages

A parser in another language (the Arduino SDK's C++ one, or yours) passes if it gives every `decode` output and refuses every `decode` error. A device that only receives lines needs only the `decode` cases; one that sends lines too (acks, events, reports) should pass the `encode` cases for the kinds of values it sends.

## Changing the vectors

The vectors are the contract. A change to the format starts here and in [WIREFORMAT.md](../WIREFORMAT.md), then the code on both sides. Raise `version` when a change could break an existing device.
