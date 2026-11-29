/**
 * UsbLink.mjs: finding the hub on USB, and staying connected to it.
 *
 * A page never has to think about USB ports. It calls sm.connect() once,
 * from a click, to pick the hub in the browser's chooser. After that, this
 * class finds the hub again by itself: when the page loads, when the hub is
 * plugged back in, and when another tab lets go of it.
 *
 * A few words:
 * - Permitted ports: the ports this page has been allowed to use before.
 *   The browser remembers them, and hands them over with getPorts().
 * - Search: opening each permitted port in turn and asking `hub status`,
 *   keeping the first one that answers like a hub (js/internal/Hub.mjs).
 * - Problem: why there's no hub right now, as a short code a page can show
 *   (js/README.md, "Connecting"): busy, none, not-a-hub, lost, cancelled,
 *   no-usb, no-answer.
 *
 * Why open every port, instead of the first one like the old software did?
 * Because the first one may not be the hub. The browser can't tell boards
 * apart before they're opened: every C3, C6 and S3 on its built-in port
 * looks exactly the same to it. And it remembers boards that aren't hubs at
 * all, like a candle that was once flashed from this page. Asking each one
 * is the only way to be sure (docs/HUB.md, "What WebSerial actually does").
 *
 * And why the retry when it's busy? A hub open in another tab can't be
 * opened here. When that tab closes, the browser frees the port a few
 * seconds later, and nothing tells this page. So while the only hub is
 * busy, the search runs again every few seconds, and the hub moves over by
 * itself.
 */

import { SerialLink } from './SerialLink.mjs';

// The chooser shows boards with these USB vendor ids: Espressif's own
// (built-in ports on S3, C3, C6), and the USB-to-serial chips on original
// ESP32 boards: Silicon Labs, WCH and FTDI.
export const FILTERS = Object.freeze([
  { usbVendorId: 0x303A },
  { usbVendorId: 0x10C4 },
  { usbVendorId: 0x1A86 },
  { usbVendorId: 0x0403 },
]);

// How often to look again while the hub is busy elsewhere, or silent.
export const RETRY_MS = 3000;

const MESSAGES = Object.freeze({
  'busy': 'The hub is open in another tab or program',
  'none': 'No hub is connected yet: connect() picks one',
  'not-a-hub': 'That board did not answer like a Scene Machine hub',
  'lost': 'The hub was unplugged, or stopped working',
  'cancelled': 'No port was chosen',
  'no-usb': 'This browser cannot use USB serial ports: ' +
    'try Chrome or Edge on a computer',
  'no-answer': 'The hub stopped answering. Is another program, like a ' +
    'serial monitor, reading its port?',
});


/**
 * Which USB API this browser offers for reaching a hub. Only WebSerial for
 * now; WebUSB comes in milestone 13 (ROADMAP.md).
 *
 * @param {object} [navigator] globalThis.navigator
 * @returns {'webserial'|null}
 */
export function choose (navigator) {
  return navigator && 'serial' in navigator ? 'webserial' : null;
}


/**
 * An Error for a problem code, as connect() rejects with.
 *
 * @param {string} code
 * @returns {Error} with code
 */
export function problemError (code) {
  const error = new Error(MESSAGES[code] ?? code);
  error.code = code;
  return error;
}

export class UsbLink {
  #serial;
  #hub;
  #clock;
  #onChange;
  #link = null;
  #problem = 'none';
  #wanted = true;         // false after disconnect(), until connect()
  #searching = null;      // the search in progress, if any
  #retryTimer = null;

  /**
   * @param {object} options
   * @param {object|null} options.serial navigator.serial, or null
   * @param {object} options.hub the Hub (js/internal/Hub.mjs)
   * @param {object} options.clock the SDK's clock
   * @param {function(): void} options.onChange connected or problem changed
   */
  constructor ({ serial, hub, clock, onChange }) {
    this.#serial = serial ?? null;
    this.#hub = hub;
    this.#clock = clock;
    this.#onChange = onChange;
    if (!this.#serial) this.#problem = 'no-usb';
  }

  // Whether a hub is connected and answering.
  get connected () {
    return this.#hub.connected;
  }

  // Why there's no hub, or null while one is connected.
  get problem () {
    return this.connected ? null : this.#problem;
  }

  // Starts watching for hubs, and looks for one now. Once that first look
  // is done, onChange is called whatever it found, so a page always hears
  // where things stand.
  start () {
    if (!this.#serial) {
      this.#onChange();
      return;
    }
    this.#serial.addEventListener('connect', () => {
      if (this.#wanted && !this.connected) this.#search();
    });
    this.#serial.addEventListener('disconnect', event => {
      if (event.target === this.#link?.port) this.#lost(this.#link);
    });
    this.#search().then(() => this.#onChange());
  }

  /**
   * Shows the browser's chooser and connects to the board picked. Must be
   * called from a click: the chooser is the first thing it does, because
   * browsers only allow it straight after one.
   *
   * @throws {Error} with code: cancelled, busy, not-a-hub, lost or no-usb
   */
  async connect () {
    if (!this.#serial) throw problemError('no-usb');
    let port;
    try {
      port = await this.#serial.requestPort({ filters: FILTERS });
    } catch (error) {
      if (error?.name === 'NotFoundError') throw problemError('cancelled');
      throw error;
    }
    this.#wanted = true;
    await this.#searching;
    if (this.connected && this.#link?.port === port) return;
    if (this.connected) await this.#drop(null);
    const result = await this.#tryPort(port);
    if (result === 'ok') return;
    const code = result === 'dead' ? 'lost' : result;
    this.#setProblem(code);
    if (code === 'busy') this.#retryLater();
    throw problemError(code);
  }

  // Closes the hub, and stops looking for it until the next connect().
  async disconnect () {
    this.#wanted = false;
    this.#clock.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    await this.#searching;
    await this.#drop('none');
  }

  /**
   * The Hub saw a sign of trouble (its onTrouble): drop the link, and look
   * again shortly.
   *
   * @param {string} code
   */
  async trouble (code) {
    await this.#drop(code);
    this.#retryLater();
  }

  /**
   * Looks through the permitted ports for a hub. Only one search runs at a
   * time; asking again while one runs gets the same one.
   *
   * @returns {Promise<void>}
   */
  #search () {
    if (this.#searching) return this.#searching;
    this.#searching = (async () => {
      try {
        if (!this.#wanted || this.connected) return;
        const ports = await this.#serial.getPorts();
        let busy = false;
        for (const port of ports) {
          const result = await this.#tryPort(port);
          if (result === 'ok' || !this.#wanted) return;
          if (result === 'busy') busy = true;
        }
        if (busy) {
          this.#setProblem('busy');
          this.#retryLater();
        } else if (this.#problem !== 'lost') {
          this.#setProblem('none');
        }
      } finally {
        this.#searching = null;
      }
    })();
    return this.#searching;
  }

  /**
   * Opens one port and asks whether it's a hub.
   *
   * @param {object} port
   * @returns {Promise<'ok'|'busy'|'dead'|'not-a-hub'>}
   */
  async #tryPort (port) {
    if (port.connected === false) return 'dead';
    const link = new SerialLink(port, {
      onLine: line => {
        if (this.#link === link) this.#hub.handleLine(line);
      },
      onLost: () => this.#lost(link),
    });
    try {
      await link.open();
    } catch {
      // The same error means "open elsewhere" and "unplugged since": a port
      // that's no longer connected is the second (docs/HUB.md).
      return port.connected === false ? 'dead' : 'busy';
    }
    this.#link = link;
    try {
      await this.#hub.attach(link);
    } catch {
      if (this.#link === link) this.#link = null;
      await link.close();
      return 'not-a-hub';
    }
    this.#clock.clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#problem = null;
    this.#onChange();
    return 'ok';
  }

  // The link stopped working: the hub was unplugged, or crashed.
  #lost (link) {
    if (link !== this.#link) return;
    this.#drop('lost');
  }

  /**
   * Lets go of the current link.
   *
   * @param {string|null} problem the reason to report, or null for none
   */
  async #drop (problem) {
    const link = this.#link;
    this.#link = null;
    const was = this.connected;
    this.#hub.detach();
    if (problem) this.#problem = problem;
    if (was || problem) this.#onChange();
    await link?.close();
  }

  // Records a problem, telling the page if it's new.
  #setProblem (code) {
    if (this.#problem === code) return;
    this.#problem = code;
    this.#onChange();
  }

  // Searches again in a few seconds, unless one is already arranged.
  #retryLater () {
    if (this.#retryTimer !== null) return;
    this.#retryTimer = this.#clock.setTimeout(() => {
      this.#retryTimer = null;
      this.#search();
    }, RETRY_MS);
  }
}
