/**
 * Emitter.mjs: a tiny event emitter, for on() and off().
 *
 * Why our own, instead of the browser's built-in EventTarget? It's only a few
 * lines, it hands each listener the payload itself (no event.detail to unwrap),
 * and it sends a listener's mistake to the SDK's own "error" event, where a
 * page is already listening, rather than to the browser console where nobody
 * may look.
 *
 * An event is a named moment the SDK tells your page about: "hub-changed",
 * "device-changed", "device-event". You listen with on(name, fn) and stop
 * with off(name, fn); the SDK calls every listener with one payload object.
 *
 * A listener that throws doesn't stop the others. Its error is passed on as
 * an "error" event, so a bug in one part of a page can't break the rest.
 */

export class Emitter {
  #listeners = new Map();

  /**
   * Starts calling fn whenever the event happens.
   *
   * @param {string} event
   * @param {function(object): void} fn
   */
  on (event, fn) {
    if (typeof fn !== 'function') throw new TypeError('on() needs a function');
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(fn);
  }

  /**
   * Stops calling fn for the event.
   *
   * @param {string} event
   * @param {function(object): void} fn
   */
  off (event, fn) {
    this.#listeners.get(event)?.delete(fn);
  }

  /**
   * Calls every listener for the event with the payload.
   *
   * @param {string} event
   * @param {object} payload
   */
  emit (event, payload) {
    const listeners = [...(this.#listeners.get(event) ?? [])];
    if (event === 'error' && listeners.length === 0) {
      console.error(payload?.error ?? payload);   // don't lose errors
      return;
    }
    for (const fn of listeners) {
      try {
        fn(payload);
      } catch (error) {
        if (event === 'error') {
          console.error(error);   // an error listener failed: nowhere else
        } else {
          this.emit('error', { error, context: `a "${event}" listener` });
        }
      }
    }
  }
}
