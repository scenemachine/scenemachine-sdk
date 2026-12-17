/**
 * all.mjs: the list of every test file.
 *
 * Why a hand-written list, instead of finding test files automatically? A
 * browser can't list the files in a folder, so the test page couldn't find them
 * on its own. One list, imported by both the page and the terminal, keeps the
 * two ways of running in step.
 *
 * Both ways of running the tests (run.mjs in a terminal, index.html in a
 * browser) import this one list, so they always run the same tests. When you
 * add a test file, add it here.
 */
import './message.test.mjs';
import './core.test.mjs';
import './room.test.mjs';
import './plugin.test.mjs';
import './hub.test.mjs';
import './usb.test.mjs';
import './effects.test.mjs';
import './lighteffects.test.mjs';
import './names.test.mjs';
import './setup.test.mjs';
import './update.test.mjs';
import './dist.test.mjs';
