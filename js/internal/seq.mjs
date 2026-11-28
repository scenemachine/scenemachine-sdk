/**
 * seq.mjs: chooses sequence numbers.
 *
 * Every state the SDK sends carries a sequence number ("seq"). A device only
 * acts on a seq newer than the last one it applied.
 *
 * Why bother? The radio loses packets now and then, so the SDK sends every
 * state several times, and again every second. A device needs a way to tell
 * "new" from "I've already done this": otherwise a repeat would restart a
 * fade, and an old state arriving late could undo a newer one. A number that
 * only goes up does both jobs, because newer always means bigger.
 *
 * And why not simply count 1, 2, 3? Because the count would start over at 1
 * whenever the page reloads, and every device would then ignore the page as
 * old news. So the count is tied to the clock: a seq is the larger of "one
 * more than last time" and the number of tenths of a second since the start
 * of 2026. After a reload the clock has moved on, so the numbers keep rising
 * as long as a page averages under 10 states a second.
 *
 * How long does it last? A seq can go up to 999,999,999,999 (the largest
 * whole number a message may carry), which at ten a second is about 3,000
 * years. Devices keep it in a 64-bit number, so nobody running a room in
 * 2050 has to think about it.
 */

// The moment seq counts from: 2026-01-01 00:00 UTC.
export const SEQ_EPOCH = Date.UTC(2026, 0, 1);

// The largest seq: the largest whole number a message may carry.
const MAX_SEQ = 999999999999;


/**
 * The next sequence number.
 *
 * @param {number} now the time, in milliseconds since 1970 (Date.now())
 * @param {number} [last] the last seq handed out, if any
 * @returns {number} a whole number from 0 to 999,999,999,999
 * @throws {RangeError} if they have run out (in about the year 5200)
 */
export function nextSeq (now, last = -1) {
  const fromClock = Math.max(0, Math.floor((now - SEQ_EPOCH) / 100));
  const seq = Math.max(fromClock, last + 1);
  if (seq > MAX_SEQ) {
    throw new RangeError('Sequence numbers have run out');
  }
  return seq;
}
