# Contributing

Thanks for helping. Scene Machine is a Rabbit Hole Recreation Services project, open to everyone. It's early: designs first, then code ([roadmap](ROADMAP.md)). Issues and ideas are welcome now; code follows the milestones.

## The ground rules

- **The message format is the contract.** [docs/MESSAGE_FORMAT.md](docs/MESSAGE_FORMAT.md) and its test vectors in `docs/test-vectors/` define what every device and the SDK must agree on. A change to the format starts as a change to the doc and the vectors, then the code on both sides.
- **Keys are forever.** A key, once released, never changes meaning; a new meaning gets a new key.
- **No secrets.** No Wi-Fi passwords, API keys or tokens in code, docs or examples.
- **Links are relative** (`docs/HUB.md`, `../js/README.md`), so the docs work on GitHub, on the Pages site, and wherever the repository lives later.

## JavaScript (`js/`)

- **Plain ES modules**, written to run in the browser exactly as committed: no build step, no transpiling. The bundles in `dist/` are made from them by `sh js/build.sh` (rollup and terser, fetched by npx) and never edited by hand: after changing `js/`, build again before a release commit, and `sh js/build.sh --check` says whether `dist/` is current. The version lives in `arduino/library.properties`; the build copies it into `js/version.mjs`.
- **Zero runtime dependencies.** Tools for releases (generating `.d.ts` files) are fine; nothing a user has to install.
- **One class per `.mjs` file**, named after the class (`SceneMachine.mjs`); other modules lowercase (`message.mjs`). Importing a file has no side effects.
- **Every file starts with a short, friendly introduction** (a web page puts it on the page instead; see [Pages and their look](#pages-and-their-look)): what the file is for, and the few words someone needs to follow it (what a "message" or a "filter" is), for anyone poking around before they've read the docs. A sentence or two per word, and a pointer to the doc with the full story.
- **Say why, when the structure isn't obvious.** If a newcomer might wonder "why is it built like this?", answer them in the introduction, as a question and a plain answer: "Why not just call `setTimeout()` like everyone else? Because of testing. ..." Put it after the file says what it is, so the reader knows what's being explained, and name the general idea if it has one ("often called injecting a clock") so they can look it up. A short paragraph, friendly, no jargon left undefined. `js/internal/clock.mjs` is the model.
- **JSDoc on every class and public method**, with types, because that's where TypeScript users and editors get their types. Comments explain why, not what.
- **Example code in comments goes under `@example`**, at the end of the JSDoc block, so editors show it as code. Plain text that isn't JavaScript (a shell command, a sample message) stays as text.
- **One-line comments use `//`**, not `/** ... */`. Keep `/** */` for comments with several lines or with tags like `@param` and `@type`.
- **Two blank lines before each top-level function**, counted from the top of its JSDoc comment, so the comment stays with its function.
- **Lines are at most 80 characters**, code and comments alike, in `.mjs` and `.html` files. Wrap long calls one argument group per line, and split long messages with `+`. To check: `awk 'length > 80 { print FILENAME ":" FNR }' js/*.mjs js/*/*.mjs js/*/*/*.mjs js/*/*.html js/*/*/*.html examples/*/*.html assets/css/*.css`.
- **No DOM, no globals, no UI** in the SDK. It talks to the page only through its methods and events.
- **Classes take what they depend on** (the clock, the USB link) so tests can pass fakes. The public API never exposes those hooks; tests use fakes of the browser's own objects.

## Pages and their look

- **Every page in the repository links one stylesheet,** [`assets/css/scenemachine.css`](assets/css/scenemachine.css): the examples, the test runner and the manual test pages. Colors live there as tokens, with dark mode, so a change there restyles every page. Images go in `assets/img/`.
- **Link it relatively** (`../../assets/css/scenemachine.css`), like every other link.
- **Use its classes** (`.card`, `button.primary`, `.status` with `.good`, `.bad` or `.wait`, `.log`, `.intro`) before writing new styles. A page may add a small `<style>` for what's truly its own, using the tokens (`var(--line)`, `var(--mono)`).
- **The SDK never uses it.** `js/` has no UI; a page that uses the SDK styles itself.
- **A page explains itself on the page,** not in a comment: what it's for, what you need, what to try, and why it exists, in the same friendly words a file's introduction would use. Then it documents itself both ways, read in the browser or in the source. The explanation stays outside the cards, as plain text (`<p class="intro">`, or a whole `<section class="intro">` with its own headings), so it's always clear what's information and what's the working page. Its top comment is one line naming it.
- The same 80-character lines, in `.css` too.

## Tests

- **Logic gets tests in the same change** that adds it.
- **The tiny runner in `js/tests/` has no dependencies.** Its API is shaped like QUnit: `test('name', assert => { assert.equal(...); assert.deepEqual(...); assert.ok(...); assert.throws(...) })`. Run everything either way:
  - **From a terminal:** `node js/tests/run.mjs` (Node 22 or later). It prints each failure and exits with 1 if anything failed. Deno and Bun should work too, but aren't tested yet.
  - **In a browser:** serve the repository's root (`python3 -m http.server 8000`) and open `http://localhost:8000/js/tests/`.
- **New test files** are listed in `js/tests/all.mjs`, so both ways run them.
- **`message.mjs` is tested hardest:** the shared vectors, round trips, and seeded fuzzing ([MESSAGE_FORMAT.md](docs/MESSAGE_FORMAT.md#tested-to-death)).
- USB code is tested against fake `navigator.serial` and `navigator.usb`, then by hand with the [examples](examples/README.md) on real hardware: one hub of each kind in [the test set](docs/HUB.md#tested-on-every-release), not just the recommended S3.

## Arduino (`arduino/`)

- An ordinary Arduino library: `library.properties`, `src/`, `examples/`. The `arduino/` folder is the library itself.
- Small enough for an AVR Nano where it touches the message parser: no heap allocation while parsing.
- Every sketch includes the library instead of copying its code.
- Examples stay minimal; product firmware for a real prop lives in its own project. Hub and Leds are the exceptions: they are the real firmware we publish (`arduino/tools/release.py`), so they're kept readable, but not cut down.
- **The same style as the JavaScript:** a friendly introduction at the top of every file, a "why" where the structure isn't obvious, `/** ... */` above functions and classes, `//` for one-line comments, two blank lines before each top-level function, and at most 80 characters a line. To check: `awk 'length > 80 { print FILENAME ":" FNR }' arduino/src/* arduino/examples/*/*.ino arduino/tests/*.* arduino/tests/*/*.ino`.
- **Names read aloud.** A newcomer should know what a line does without looking anything up:
  - every call is a verb that says what happens (`setName`, `newState`, `report`, `sendEvent`), except `begin()`, which every Arduino newcomer knows from `Serial.begin()`;
  - the words are VOCAB.md's (state, event, report, name, type, tags);
  - classes start with `SceneMachine` (`SceneMachineDevice`), so they can't collide with other libraries;
  - a sketch's device is always `me`, the board itself as the room sees it, and never `sm`, which is the JavaScript `SceneMachine`, the whole room;
  - one step per line in `setup()`.
- **Examples spell things out:** an `if`/`else` rather than `?:`, one idea per line, and a comment for anything a newcomer would ask about.
- Before a change to the hub lands, `sh arduino/tests/build.sh` compiles every sketch for every hub family, and `arduino/tests/hub_test.py` passes on real boards ([arduino/README.md](arduino/README.md#testing)). The Python there is a developer tool, in the same style; nothing a user installs depends on it.
- The parser is tested against the same vectors as the JS, on a computer: `python3 arduino/tests/message_test.py`. It stays plain C++, with nothing from Arduino, so it can be.

## Writing a plugin

Plugins teach the SDK a new family of devices ([how](js/README.md#writing-a-plugin)). To propose one, open an issue saying what devices it covers and which hub pipe it needs (ESP-NOW, serial, HTTP or UDP). If it needs something the hub can't do yet, say so: that's a hub change, and worth discussing first.

## License

Everything here is under the [MIT license](LICENSE), © Rabbit Hole Recreation Services, Limited. By contributing, you agree that your contribution is released under it too.

## Docs

Plain, friendly English. Say what a thing does before how. Write an ellipsis as three periods (`...`), not the single `…` character, in docs and code alike. Use words as [VOCAB.md](docs/VOCAB.md) defines them, and add a word there when you introduce one. Two that are easy to mix up: a **message** is one `key=value` piece of our format (`seq=1042&effect=flame`), on whatever carries it, and a **line** is a line of text on a serial port (the hub's USB requests and answers, a Serial Monitor). Call our unit a message, even where it travels as a line. Every doc that describes something not yet built says so at the top.
