# Contributing

Thanks for helping. Scene Machine is a Rabbit Hole Recreation Services project, open to everyone. It's early: designs first, then code ([roadmap](ROADMAP.md)). Issues and ideas are welcome now; code follows the milestones.

## The ground rules

- **The wire format is the contract.** [docs/WIREFORMAT.md](docs/WIREFORMAT.md) and its test vectors in `docs/test-vectors/` define what every device and the SDK must agree on. A change to the format starts as a change to the doc and the vectors, then the code on both sides.
- **Keys are forever.** A key, once released, never changes meaning; a new meaning gets a new key.
- **No secrets.** No Wi-Fi passwords, API keys or tokens in code, docs or examples.
- **Links are relative** (`docs/HUB.md`, `../js/README.md`), so the docs work on GitHub, on the Pages site, and wherever the repository lives later.

## JavaScript (`js/`)

- **Plain ES modules**, written to run in the browser exactly as committed: no build step, no transpiling.
- **Zero runtime dependencies.** Tools for releases (generating `.d.ts` files) are fine; nothing a user has to install.
- **One class per `.mjs` file**, named after the class (`SceneMachine.mjs`); other modules lowercase (`wire.mjs`). Importing a file has no side effects.
- **JSDoc on every class and public method**, with types, because that's where TypeScript users and editors get their types. Comments explain why, not what.
- **No DOM, no globals, no UI** in the SDK. It talks to the page only through its methods and events.
- **Classes take what they depend on** (the clock, the USB link) so tests can pass fakes. The public API never exposes those hooks; tests use fakes of the browser's own objects.

## Tests

- **Logic gets tests in the same change** that adds it.
- **The tiny runner in `js/tests/` has no dependencies.** Run everything by opening `js/tests/index.html` in a browser, or from a terminal with `node js/tests/run.mjs` (Deno and Bun work too).
- **`wire.mjs` is tested hardest:** the shared vectors, round trips, and seeded fuzzing ([WIREFORMAT.md](docs/WIREFORMAT.md#tested-to-death)).
- USB code is tested against fake `navigator.serial` and `navigator.usb`, then by hand with the [examples](examples/README.md) on real hardware: one hub of each kind in [the test set](docs/HUB.md#tested-on-every-release), not just the recommended S3.

## Arduino (`arduino/`)

- An ordinary Arduino library: `library.properties`, `src/`, `examples/`.
- Small enough for an AVR Nano where it touches the line parser: no heap allocation while parsing.
- Every sketch includes the library instead of copying its code.
- The parser is tested against the same vectors as the JS.

## Writing a plugin

Plugins teach the SDK a new family of devices ([how](js/README.md#writing-a-plugin)). To propose one, open an issue saying what devices it covers and which hub pipe it needs (ESP-NOW, serial, HTTP or UDP). If it needs something the hub can't do yet, say so: that's a hub change, and worth discussing first.

## License

Everything here is under the [MIT license](LICENSE), © Rabbit Hole Recreation Services, Limited. By contributing, you agree that your contribution is released under it too.

## Docs

Plain, friendly English. Say what a thing does before how. Use words as [VOCAB.md](docs/VOCAB.md) defines them, and add a word there when you introduce one. Every doc that describes something not yet built says so at the top.
