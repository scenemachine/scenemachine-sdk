/**
 * stripes.mjs: bands of color along the strip, the twin of
 * arduino/src/effects/stripes.cpp.
 */

import { blend } from './math.mjs';
import {
  WHITE, readColorKey, readColors, readLevel, readList, readMilli,
} from './tools.mjs';


/**
 * A position on a strip, as written: a pixel (`30`), or a percentage
 * (`12.5%`) in thousandths of a percent. Anything else is pixel 0.
 *
 * @returns {{value: number, percent: boolean}}
 */
function readPosition (text) {
  const percent = text.endsWith('%');
  const t = percent ? text.slice(0, -1) : text;
  let i = 0;
  let whole = 0;
  let part = 0;
  let digits = 0;
  const isDigit = ch => ch >= '0' && ch <= '9';
  while (i < t.length && isDigit(t[i])) {
    whole = Math.min(whole * 10 + Number(t[i++]), 100000);
  }
  if (i < t.length && t[i] === '.') {
    i++;
    while (i < t.length && isDigit(t[i])) {
      if (digits < 3) part = part * 10 + Number(t[i]);
      digits++;
      i++;
    }
  }
  if (i !== t.length || t.length === 0) return { value: 0, percent };
  while (digits++ < 3) part *= 10;
  if (!percent) return { value: whole, percent };
  return { value: Math.min(whole * 1000 + part, 100000), percent };
}


function readStripes (values, e) {
  e.color = readColorKey(values, 'color', WHITE);
  e.colors = readColors(values);
  e.starts = readList(values, 'starts').map(readPosition);
  e.soften = readLevel(values, 'blend', 255, 0);
  e.scroll = readMilli(values, 'scroll', -1000, 1000, 0);
}


/**
 * The bands on a strip this long, sorted, in 256ths of a pixel: a pixel
 * takes the band its middle is in. A band starting where a later one does
 * is dropped.
 */
function stripeBands (e, count, wrap, evenly) {
  let n = e.colors.length || 1;
  const given = e.starts.length > 0 && !evenly;
  if (given && e.starts.length < n) n = e.starts.length;
  const length = count * 256;
  const bands = [];
  for (let i = 0; i < n; i++) {
    let start;
    if (!given) {
      start = Math.floor(i * length / n);
    } else if (e.starts[i].percent) {
      start = Math.floor(e.starts[i].value * length / 100000);
    } else {
      start = e.starts[i].value >= count ? length : e.starts[i].value * 256;
    }
    if (wrap && start >= length) start = 0;
    bands.push({ start, color: e.colors.length ? e.colors[i] : e.color });
  }
  bands.sort((a, b) => a.start - b.start);   // stable: equal ones keep order
  const kept = [];
  for (const band of bands) {
    if (kept.length && kept.at(-1).start === band.start) {
      kept[kept.length - 1] = band;
    } else {
      kept.push(band);
    }
  }
  while (!wrap && kept.length > 1 && kept.at(-1).start >= length) kept.pop();
  return kept;
}


// How far a scrolling pattern has moved, in 256ths of a pixel.
function scrollOffset (ms, scroll, length) {
  const moved = (ms * Math.abs(scroll) * 2) % 1000000;
  return Math.floor(moved * length / 1000000);
}


// One pixel of stripes (stripes.cpp says how blend works).
function drawStripes (e, ms, pixel, count) {
  const wrap = e.scroll !== 0;
  let evenly = false;
  if (count === 1) {
    if (!wrap) return e.colors.length ? e.colors[0] : e.color;
    count = e.colors.length || 1;
    pixel = 0;
    evenly = true;
  }
  const bands = stripeBands(e, count, wrap, evenly);
  const n = bands.length;
  const length = count * 256;

  let x = pixel * 256 + 128;
  if (wrap) {
    const moved = scrollOffset(ms, e.scroll, length);
    x = e.scroll > 0 ? (x + length - moved) % length : (x + moved) % length;
  }

  if (e.soften === 0 || n === 1) {
    let i = 0;
    while (i + 1 < n && bands[i + 1].start <= x) i++;
    if (wrap && x < bands[0].start) i = n - 1;
    return bands[i].color;
  }

  const anchors = bands.map((band, i) => {
    const lo = i === 0 && !wrap ? 0 : band.start;
    let hi;
    if (i + 1 < n) {
      hi = bands[i + 1].start;
    } else {
      hi = wrap ? length + bands[0].start : length;
    }
    return Math.floor((lo + hi) / 2);
  });
  if (!wrap) {
    const first = anchors[0];
    const span = anchors[n - 1] - first;
    for (let i = 0; i < n; i++) {
      anchors[i] = 128 + Math.floor((anchors[i] - first) * (length - 256) /
        span);
    }
    if (x <= anchors[0]) return bands[0].color;
    if (x >= anchors[n - 1]) return bands[n - 1].color;
  } else if (x < anchors[0]) {
    x += length;
  }

  let k = 0;
  while (k + 1 < n && anchors[k + 1] <= x) k++;
  const next = (k + 1) % n;
  const from = anchors[k];
  const to = k + 1 < n ? anchors[k + 1] : anchors[0] + length;
  const edge = k + 1 < n ? bands[k + 1].start : bands[0].start + length;
  const span = to - from;
  const into = x - from;
  const edgeAt = Math.min(Math.max(edge - from, 0), span);
  let amount = Math.trunc((edgeAt * e.soften + (into - edgeAt) * 255) * 255 /
    (span * e.soften));
  amount = Math.min(Math.max(amount, 0), 255);
  return blend(bands[k].color, bands[next].color, amount);
}


export const stripes = {
  name: 'stripes', read: readStripes, draw: drawStripes,
};
