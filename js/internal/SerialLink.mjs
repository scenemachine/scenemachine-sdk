/**
 * SerialLink.mjs: one open serial port, as lines of text in and out.
 *
 * WebSerial, the browser's way to talk to a USB serial port, hands over
 * raw bytes in whatever chunks they arrive: half a line, or three and a
 * bit. This class turns that into whole lines, and back.
 *
 * A few words:
 * - Port: a SerialPort object from navigator.serial, standing for one board
 *   on USB. Once its board is unplugged, the object is dead for good;
 *   plugging the board back in gives a new one (docs/HUB.md, "What WebSerial
 *   actually does").
 * - Stream: how WebSerial gives the bytes: port.readable to read,
 *   port.writable to write. Only one reader and one writer may hold each at
 *   a time; holding one is called a "lock".
 * - Lost: the board went away while open (unplugged, or crashed), and
 *   reading failed.
 *
 * Why so careful about closing? A port that isn't closed properly stays
 * locked: the next open() fails, and the hub looks "busy" until the page
 * is reloaded. So close() cancels the reader, releases both locks and
 * closes the port, ignoring each step's errors, and is safe to call twice.
 *
 * It never calls setSignals(): on ESP32 boards, changing DTR and RTS can
 * restart the chip (docs/HUB.md, "Notes for the USB link").
 */

export class SerialLink {
  #port;
  #onLine;
  #onLost;
  #reader = null;
  #writer = null;
  #closed = false;
  #reading = null;

  /**
   * @param {object} port a SerialPort
   * @param {object} handlers
   * @param {function(string): void} handlers.onLine each whole line, with
   *   its newline (and any carriage return) removed
   * @param {function(Error): void} handlers.onLost called once if reading
   *   fails or ends before close()
   */
  constructor (port, { onLine, onLost }) {
    this.#port = port;
    this.#onLine = onLine;
    this.#onLost = onLost;
  }

  // The SerialPort this link is for.
  get port () {
    return this.#port;
  }

  /**
   * Opens the port and starts reading.
   *
   * @throws whatever port.open() throws (docs/HUB.md lists them)
   */
  async open () {
    await this.#port.open({ baudRate: 115200 });
    this.#reader = this.#port.readable.getReader();
    this.#writer = this.#port.writable.getWriter();
    this.#reading = this.#read();
  }

  /**
   * Sends one line; the newline is added here.
   *
   * @param {string} line
   */
  async writeLine (line) {
    if (this.#closed || !this.#writer) throw lostError();
    await this.#writer.write(new TextEncoder().encode(line + '\n'));
  }

  // Closes everything. Safe to call more than once, and after a loss.
  async close () {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.#reader?.cancel();
    } catch {
      // Already released or broken: nothing to cancel.
    }
    await this.#reading;
    try {
      this.#writer?.releaseLock();
    } catch {
      // Already released.
    }
    try {
      await this.#port.close();
    } catch {
      // Already closed, or the board is gone.
    }
  }

  // Reads until the port ends, handing over each whole line.
  async #read () {
    const decoder = new TextDecoder();
    let tail = '';
    let lostError = null;
    try {
      while (true) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        tail += decoder.decode(value, { stream: true });
        const lines = tail.split('\n');
        tail = lines.pop();
        for (const line of lines) this.#onLine(line.replace(/\r$/, ''));
      }
    } catch (error) {
      lostError = error;
    }
    try {
      this.#reader.releaseLock();
    } catch {
      // Already released.
    }
    if (!this.#closed) {
      this.#onLost(lostError ?? new Error('The port stopped reading'));
    }
  }
}


/**
 * The error for writing to a link that's closed.
 *
 * @returns {Error} with code 'lost'
 */
function lostError () {
  const error = new Error('The hub is not connected');
  error.code = 'lost';
  return error;
}
