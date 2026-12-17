/**
 * version.mjs: which release of the SDK this is.
 *
 * One version covers the whole SDK, the JavaScript and the Arduino library
 * alike. It lives in arduino/library.properties (where the Arduino IDE
 * wants it), and js/build.sh copies it here, so a page can ask which SDK
 * it has: `import { VERSION } from './js/index.mjs'`.
 *
 * Why a file the build writes, instead of reading library.properties? A
 * browser can't read that file from a page on another site, and the source
 * has to run as committed, with no build step. So the number is written
 * down twice, and `sh js/build.sh --check` fails if the two disagree.
 */

export const VERSION = '0.5.0';
