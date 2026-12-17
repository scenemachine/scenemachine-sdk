/**
 * FakeSerial.mjs: a pretend navigator.serial, with pretend boards on it.
 *
 * WebSerial is the browser's way to reach USB serial ports. This fake
 * stands in for it in tests, so the SDK's connecting code (UsbLink,
 * SerialLink, Hub) can be put through unplugging, busy ports and boards
 * that aren't hubs, in milliseconds and with no hardware.
 *
 * Why should anyone trust a fake? Because this one copies what the real
 * thing was seen to do, error messages and all (docs/HUB.md, "What
 * WebSerial actually does", found with js/tests/manual/serial-probe.html).
 * If Chrome is ever seen doing something else, this file changes first.
 *
 * A few words:
 * - Board: something plugged into USB. makeHub() is one that speaks the
 *   hub's protocol; makeListener() answers like our Listener test sketch;
 *   makeSilent() says nothing; makeJunk() prints garbage.
 * - Port: what the page gets for a board, a FakePort. Unplugging kills it
 *   for good, like a real one; plugging the board in again makes a new one.
 * - Permitted: whether the page may use the port without asking. getPorts()
 *   returns only permitted ports; requestPort() permits the one picked.
 *
 * @example
 * const serial = new FakeSerial();
 * const hub = makeHub();
 * const port = serial.plug(hub, { permitted: true });
 * serial.unplug(port);      // reading fails: "The device has been lost."
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();


/**
 * Chrome's errors, word for word.
 *
 * @param {string} name
 * @param {string} message
 * @returns {Error}
 */
function domError (name, message) {
  if (typeof DOMException === 'function') {
    return new DOMException(message, name);
  }
  const error = new Error(message);
  error.name = name;
  return error;
}

export const ERRORS = Object.freeze({
  cancelled: () => domError('NotFoundError', "Failed to execute " +
    "'requestPort' on 'Serial': No port selected by the user."),
  cantOpen: () => domError('NetworkError', "Failed to execute 'open' on " +
    "'SerialPort': Failed to open serial port."),
  lost: () => domError('NetworkError', 'The device has been lost.'),
});

export class FakeSerial extends EventTarget {
  #ports = [];      // every port, plugged in and permitted or not
  #pick = null;     // what the next requestPort() returns

  /**
   * Plugs a board in, returning its new port. Fires "connect" for a
   * permitted port, as Chrome does.
   *
   * @param {object} board from makeHub() and friends
   * @param {object} [options]
   * @param {boolean} [options.permitted] the page may use it already
   * @param {number} [options.usbVendorId] default Espressif's
   * @returns {FakePort}
   */
  plug (board, { permitted = false, usbVendorId = 0x303A } = {}) {
    const port = new FakePort(board, usbVendorId);
    port.permitted = permitted;
    this.#ports.push(port);
    if (permitted) this.#fire('connect', port);
    return port;
  }

  /**
   * Unplugs a port's board: an open port's reading fails, "disconnect"
   * fires, and the port is dead for good.
   *
   * @param {FakePort} port
   * @param {object} [options]
   * @param {boolean} [options.stillListed] keep it in getPorts(), dead.
   *   Chrome leaves unplugged ports out of the list, but a port object the
   *   SDK got earlier is still dead, and other browsers may list it; the
   *   SDK must cope either way.
   */
  unplug (port, { stillListed = false } = {}) {
    port.unplugged();
    if (!stillListed) this.#ports = this.#ports.filter(p => p !== port);
    if (port.permitted) this.#fire('disconnect', port);
  }

  /**
   * Unplugs a board and plugs it back in, like a person would.
   *
   * @param {FakePort} port
   * @returns {FakePort} the new port
   */
  replug (port) {
    this.unplug(port);
    return this.plug(port.board, {
      permitted: port.permitted, usbVendorId: port.getInfo().usbVendorId,
    });
  }

  /**
   * Sets what the chooser returns next: a port, or null for "cancelled".
   *
   * @param {FakePort|null} port
   */
  willPick (port) {
    this.#pick = port;
  }

  async getPorts () {
    return this.#ports.filter(p => p.permitted);
  }

  async requestPort ({ filters = [] } = {}) {
    const port = this.#pick;
    this.#pick = null;
    const vendor = port?.getInfo().usbVendorId;
    if (!port || !filters.some(f => f.usbVendorId === vendor)) {
      throw ERRORS.cancelled();
    }
    port.permitted = true;
    return port;
  }

  #fire (type, port) {
    const event = new Event(type);
    Object.defineProperty(event, 'target', { value: port });
    this.dispatchEvent(event);
  }
}

export class FakePort {
  board;
  permitted = false;
  readable = null;
  writable = null;
  connected = true;
  #vendor;
  #controller = null;
  #heldElsewhere = false;

  constructor (board, usbVendorId) {
    this.board = board;
    this.#vendor = usbVendorId;
  }

  getInfo () {
    // As seen in Chrome: just the two ids, the same for every board of a kind.
    return { usbVendorId: this.#vendor, usbProductId: 0x1001 };
  }

  // Pretends another tab has the port open (or lets go of it).
  set heldElsewhere (held) {
    this.#heldElsewhere = held;
  }

  async open ({ baudRate } = {}) {
    if (!baudRate) throw new TypeError('open() needs a baudRate');
    if (!this.connected || this.#heldElsewhere || this.readable) {
      throw ERRORS.cantOpen();
    }
    this.readable = new ReadableStream({
      start: controller => {
        this.#controller = controller;
      },
    });
    this.writable = new WritableStream({
      write: chunk => this.board.heard(decoder.decode(chunk)),
    });
    this.board.opened(text => this.#say(text));
  }

  async close () {
    if (this.readable?.locked || this.writable?.locked) {
      throw new TypeError("Failed to execute 'close' on 'SerialPort': " +
        'Cannot cancel a locked stream');
    }
    this.board.closed();
    this.readable = null;
    this.writable = null;
    this.#controller = null;
  }

  // The board was unplugged: reading fails, and the port is dead.
  unplugged () {
    this.connected = false;
    try {
      this.#controller?.error(ERRORS.lost());
    } catch {
      // Already closed.
    }
    this.board.closed();
  }

  // Bytes from the board reach the page.
  #say (text) {
    try {
      this.#controller?.enqueue(encoder.encode(text));
    } catch {
      // The page has stopped reading.
    }
  }
}


/**
 * The parts every pretend board shares: it gets a say() function while
 * its port is open, and hears whole lines.
 *
 * @param {function(string, function(string): void): void} onLine
 * @returns {object} a board
 */
function board (onLine) {
  let say = null;
  let partial = '';
  const self = {
    // Lines it heard from the page, for tests to check.
    heardLines: [],
    // Text it will pour out when next opened (written while nobody read).
    backlog: '',
    opened (fn) {
      say = fn;
      if (self.backlog) {
        say(self.backlog);
        self.backlog = '';
      }
    },
    closed () {
      say = null;
    },
    heard (text) {
      partial += text;
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        self.heardLines.push(line);
        onLine(line, text => say?.(text));
      }
    },
    // Sends text to the page now, if the port is open.
    say (text) {
      say?.(text);
    },
  };
  return self;
}


/**
 * A pretend hub, speaking the protocol in docs/HUB.md.
 *
 * Tests can change how it behaves through the returned object:
 * - hub.queue, chip, usb, mac, uptime: what its report says
 * - hub.acks: MACs whose radio acks unicasts (others get ok:false)
 * - hub.mute: true to stop answering (but keep hearing)
 * - hub.splitAnswers: true to send each answer in two pieces
 * - hub.radio(from, message, rssi): a device's message arrives over the radio
 * - hub.restart(): starts again from uptime 0, sending a report
 *
 * @param {object} [options] initial report fields
 * @returns {object}
 */
export function makeHub (options = {}) {
  const hub = board((line, say) => {
    if (hub.mute) return;
    const match = /^(\S+)(?: id=(\d+))?(?: (.*))?$/.exec(line);
    if (!match) return;
    const [, pipe, idText, rest = ''] = match;
    const id = idText === undefined ? undefined : Number(idText);
    const answer = message => {
      const json = JSON.stringify(id === undefined ? message :
        { ev: message.ev, id, ...message });
      if (hub.splitAnswers) {
        const half = Math.floor(json.length / 2);
        say(json.slice(0, half));
        say(json.slice(half) + '\n');
      } else {
        say(json + '\n');
      }
    };
    const set = /^(room|name|url)=(.*)$/.exec(rest);
    if (pipe === 'hub' && rest === 'status') {
      answer(hub.report());
    } else if (pipe === 'hub' && set) {
      // name and url only on a hub that starts its own USB (docs/HUB.md)
      if (set[1] !== 'room' && hub.usb !== 'otg') {
        answer({ ev: 'error', error: 'unsupported' });
      } else {
        hub[set[1]] = set[2];
        answer(hub.report());
      }
    } else if (pipe === 'hub' && rest === 'restart-usb') {
      if (hub.usb !== 'otg') {
        answer({ ev: 'error', error: 'unsupported' });
      } else {
        answer(hub.report());
        hub.usbRestarts++;
        hub.onRestartUsb();
      }
    } else if (pipe === 'espnow') {
      const [address, ...words] = rest.split(' ');
      hub.sent.push({ to: address, message: words.join(' ') });
      answer(address === '*' ? { ev: 'sent' } :
        { ev: 'sent', ok: hub.acks.includes(address) });
    } else {
      answer({ ev: 'error', error: 'unknown pipe' });
    }
  });
  Object.assign(hub, {
    queue: 8,
    chip: 'esp32c3',
    usb: 'jtag',
    mac: '02:00:00:00:00:AA',
    room: '',
    name: '',
    url: '',
    // How many times it was asked to restart its USB, and what a test does
    // then (unplug and replug its port, say).
    usbRestarts: 0,
    onRestartUsb () {},
    uptime: 60000,
    acks: [],
    mute: false,
    splitAnswers: false,
    // Every espnow request it carried: { to: '*' | mac, message }.
    sent: [],
    report () {
      return {
        ev: 'hub', kind: 'hub', protocol: 1, firmware: '0.1.0',
        chip: hub.chip, usb: hub.usb, mac: hub.mac, channel: 1,
        queue: hub.queue, room: hub.room, name: hub.name, url: hub.url,
        radio: true, dropped: 0, uptime: hub.uptime,
      };
    },
    radio (from, message, rssi = -60) {
      hub.say(JSON.stringify({ ev: 'espnow', from, rssi, message }) + '\n');
    },
    restart () {
      hub.uptime = 50;
      hub.say(JSON.stringify(hub.report()) + '\n');
    },
  }, options);
  return hub;
}


/**
 * A pretend Listener: answers any line with an error, ending lines with
 * a carriage return and newline, as the real one does.
 *
 * @returns {object}
 */
export function makeListener () {
  return board((line, say) => {
    say('{"ev":"error","error":"unknown command"}\r\n');
  });
}


// A board that never says anything.
export function makeSilent () {
  return board(() => {});
}


// A board that answers everything with noise.
export function makeJunk () {
  return board((line, say) => say('\x00\xff garbage {not json\n'));
}
