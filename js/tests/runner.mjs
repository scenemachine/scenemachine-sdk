/**
 * runner.mjs: a tiny test runner for the SDK, with no dependencies.
 *
 * Why write our own, instead of using QUnit or Jest? Those are installed with
 * npm, and this project promises no dependencies: anyone can open the tests in
 * a browser, or run them with plain Node, without installing anything first.
 * The runner is about a hundred lines, and shaped like QUnit, so the tests
 * could move over easily if we ever switched.
 *
 * A test is a named function that makes checks ("asserts"): this value should
 * equal that one, this call should throw. The runner calls every registered
 * test and reports which passed. The same tests run in a browser page
 * (index.html) and from a terminal (run.mjs).
 *
 * It's shaped like QUnit, a popular test library, so it should feel familiar.
 *
 * @example
 * test('a tag filter', assert => {
 *   assert.equal(toMessage(...), 'seq=1042&toTags=odd&effect=flame');
 * });
 */

const registered = [];


/**
 * Registers a test. The function may be async.
 *
 * @param {string} name
 * @param {function(Assert): (void|Promise<void>)} fn
 */
export function test (name, fn) {
  registered.push({ name, fn });
}

// The checks a test makes. Each failure is recorded, and the test goes on.
export class Assert {
  constructor () {
    /** @type {string[]} */
    this.failures = [];
    this.checks = 0;
  }

  /**
   * Strict equality (===).
   *
   * @param {*} actual
   * @param {*} expected
   * @param {string} [message]
   */
  equal (actual, expected, message = '') {
    this.checks++;
    if (!Object.is(actual, expected)) {
      this.fail(message, `expected ${show(expected)}, got ${show(actual)}`);
    }
  }

  /**
   * Deep equality of plain values: objects, arrays, strings, numbers,
   * booleans and null.
   *
   * @param {*} actual
   * @param {*} expected
   * @param {string} [message]
   */
  deepEqual (actual, expected, message = '') {
    this.checks++;
    if (!deepEqual(actual, expected)) {
      this.fail(message, `expected ${show(expected)}, got ${show(actual)}`);
    }
  }

  /**
   * @param {*} value
   * @param {string} [message]
   */
  ok (value, message = '') {
    this.checks++;
    if (!value) {
      this.fail(message, `expected something truthy, got ${show(value)}`);
    }
  }

  /**
   * Passes if fn throws an instance of errorType (any error, if omitted).
   *
   * @param {function(): *} fn
   * @param {Function} [errorType]
   * @param {string} [message]
   */
  throws (fn, errorType, message = '') {
    this.checks++;
    try {
      fn();
    } catch (error) {
      if (errorType && !(error instanceof errorType)) {
        this.fail(message, `expected ${errorType.name}, ` +
          `got ${error?.constructor?.name}: ${error?.message}`);
      }
      return;
    }
    const wanted = errorType ? errorType.name : 'an error';
    this.fail(message, `expected ${wanted}, but nothing was thrown`);
  }

  /**
   * Passes if the promise rejects with an instance of errorType (any error,
   * if omitted). Await it: await assert.rejects(promise, TypeError).
   *
   * @param {Promise<*>} promise
   * @param {Function} [errorType]
   * @param {string} [message]
   * @returns {Promise<*>} the rejection's error, for further checks
   */
  async rejects (promise, errorType, message = '') {
    this.checks++;
    try {
      await promise;
    } catch (error) {
      if (errorType && !(error instanceof errorType)) {
        this.fail(message, `expected ${errorType.name}, ` +
          `got ${error?.constructor?.name}: ${error?.message}`);
      }
      return error;
    }
    const wanted = errorType ? errorType.name : 'a rejection';
    this.fail(message, `expected ${wanted}, but it resolved`);
    return undefined;
  }

  /**
   * Records a failure.
   *
   * @param {string} message
   * @param {string} detail
   */
  fail (message, detail) {
    this.failures.push(message ? `${message}: ${detail}` : detail);
  }
}


/**
 * Runs every registered test, in order.
 *
 * @param {function({
 *   name: string, passed: boolean, failures: string[], checks: number
 * }): void} [onResult] called after each test
 * @returns {Promise<{passed: number, failed: number, checks: number}>}
 */
export async function run (onResult = () => {}) {
  let passed = 0;
  let failed = 0;
  let checks = 0;
  for (const { name, fn } of registered) {
    const assert = new Assert();
    try {
      await fn(assert);
    } catch (error) {
      assert.fail('threw', `${error?.constructor?.name}: ${error?.message}`);
    }
    if (assert.checks === 0 && assert.failures.length === 0) {
      assert.fail('', 'made no checks');
    }
    const ok = assert.failures.length === 0;
    ok ? passed++ : failed++;
    checks += assert.checks;
    onResult({
      name, passed: ok, failures: assert.failures, checks: assert.checks,
    });
  }
  return { passed, failed, checks };
}


/**
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
function deepEqual (a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}


/**
 * @param {*} value
 * @returns {string} a short readable form for failure messages
 */
function show (value) {
  if (value === undefined) return 'undefined';
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
