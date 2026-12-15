/**
 * firmware.mjs: the manifest, and the images it lists (js/README.md,
 * "Firmware updates").
 *
 * A few words:
 * - Manifest: a small JSON file listing the newest image for each
 *   firmware name and board, beside the images themselves. Ours is at
 *   scenemachine.org/firmware/manifest.json; a maker can host their own.
 * - Image entry: { name, board, version, url, size, sha256, signature },
 *   as arduino/tools/sign_image.py prints it. url is relative to the
 *   manifest. sha256 and signature are URL-safe base64.
 *
 * Why does the page check the image's SHA-256 when the device does too?
 * The device would only find out at the very end, after a minute of
 * sending; a download that came back wrong (a proxy, a captive portal's
 * page) is better caught before it starts. The signature is only the
 * device's to check: a page that's been tampered with could say anything.
 */

// Ours, used unless the page names another.
export const DEFAULT_MANIFEST =
  'https://scenemachine.org/firmware/manifest.json';

/**
 * Compares two versions, like "0.2.10" and "0.3", number by number, as the
 * device does (sceneMachineCompareVersions()).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} less than 0, 0 or more than 0
 */
export function compareVersions (a, b) {
  const split = v => String(v).split(/(\d+)/).filter(s => s !== '');
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const numbers = /^\d+$/.test(x[i]) && /^\d+$/.test(y[i]);
    const d = numbers ? Number(x[i]) - Number(y[i])
      : (x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Reads a manifest.
 *
 * @param {string} url
 * @param {function} fetchFn fetch, or a test's stand-in
 * @returns {Promise<{url: string, images: object[]}>}
 * @throws {Error} code 'manifest' if it can't be read
 */
export async function readManifest (url, fetchFn) {
  let manifest;
  try {
    const response = await fetchFn(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    manifest = await response.json();
  } catch (cause) {
    const error = new Error(`Couldn't read the firmware list at ${url}: ` +
      cause.message);
    error.code = 'manifest';
    throw error;
  }
  if (!Array.isArray(manifest?.images)) {
    const error = new Error(`${url} has no images list`);
    error.code = 'manifest';
    throw error;
  }
  return { url, images: manifest.images.filter(isEntry) };
}

/**
 * The newest image for a firmware name and board, or null.
 *
 * @param {{images: object[]}} manifest
 * @param {string} name
 * @param {string} board
 * @returns {object|null}
 */
export function newestImage (manifest, name, board) {
  let best = null;
  for (const image of manifest.images) {
    if (image.name !== name || image.board !== board) continue;
    if (!best || compareVersions(image.version, best.version) > 0) {
      best = image;
    }
  }
  return best;
}

/**
 * Downloads an image, and checks its size and SHA-256 against its entry.
 *
 * @param {{url: string}} manifest
 * @param {object} entry
 * @param {function} fetchFn
 * @returns {Promise<Uint8Array>}
 * @throws {Error} code 'download' or 'corrupt'
 */
export async function downloadImage (manifest, entry, fetchFn) {
  const url = new URL(entry.url, manifest.url).href;
  let bytes;
  try {
    const response = await fetchFn(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (cause) {
    const error = new Error(`Couldn't download ${url}: ${cause.message}`);
    error.code = 'download';
    throw error;
  }
  const sha = base64url(new Uint8Array(
    await globalThis.crypto.subtle.digest('SHA-256', bytes)));
  if (bytes.length !== entry.size || sha !== entry.sha256) {
    const error = new Error(`${url} isn't the image the firmware list ` +
      'describes (its size or SHA-256 is different)');
    error.code = 'corrupt';
    throw error;
  }
  return bytes;
}

/**
 * Bytes as URL-safe base64 with no padding, as messages and the hub carry
 * them.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base64url (bytes) {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The start of an update, as the device takes it.
 *
 * @param {object} entry
 * @param {{downgrade?: boolean}} [options]
 * @returns {string}
 */
export function startMessage (entry, { downgrade = false } = {}) {
  let message = `upd=${entry.name}&v=${entry.version}&board=${entry.board}` +
    `&size=${entry.size}&sha=${entry.sha256}`;
  if (downgrade) message += '&down=1';
  return message;
}

// Whether a manifest item has what an image entry needs.
function isEntry (e) {
  return e && typeof e.name === 'string' && typeof e.board === 'string' &&
    typeof e.version === 'string' && typeof e.url === 'string' &&
    Number.isInteger(e.size) && typeof e.sha256 === 'string' &&
    typeof e.signature === 'string';
}
