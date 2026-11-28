/**
 * stripes.cpp: bands of color along the strip, hard-edged or blended into
 * a gradient, standing still or scrolling (docs/EFFECTS.md, "stripes").
 */

#include "EffectTools.h"

using namespace SceneMachineMath;
using namespace SceneMachineEffectTools;


/**
 * A position on a strip, as written: a pixel (`30`), or a percentage of the
 * strip (`12.5%`), in thousandths of a percent. Anything else is pixel 0.
 */
static void readPosition(const SceneMachineValue &value, uint32_t &out,
                         bool &percent) {
  const char *t = value.text();
  uint8_t len = value.length();
  percent = len > 0 && t[len - 1] == '%';
  if (percent) len--;
  out = 0;
  uint32_t whole = 0;
  uint32_t part = 0;
  uint8_t i = 0;
  int digits = 0;
  while (i < len && t[i] >= '0' && t[i] <= '9') {
    whole = whole * 10 + (t[i++] - '0');
    if (whole > 100000) whole = 100000;
  }
  if (i < len && t[i] == '.') {
    i++;
    while (i < len && t[i] >= '0' && t[i] <= '9') {
      if (digits < 3) part = part * 10 + (t[i] - '0');
      digits++;
      i++;
    }
  }
  if (i != len || len == 0) return;      // not a position: pixel 0
  while (digits++ < 3) part *= 10;
  if (!percent) {
    out = whole;
  } else {
    out = whole * 1000 + part;
    if (out > 100000) out = 100000;
  }
}


// The state's `starts` list, for stripes.
static void readStarts(const SceneMachineMessage &state,
                       SceneMachineEffect &e) {
  SceneMachineValue list = state["starts"];
  uint8_t n = list.count();
  if (n > SM_MAX_COLORS) n = SM_MAX_COLORS;
  for (uint8_t i = 0; i < n; i++) {
    readPosition(list.item(i), e.starts[i], e.startIsPercent[i]);
  }
  e.startCount = n;
}


static void readStripes(const SceneMachineMessage &state,
                        SceneMachineEffect &e) {
  e.color = readColor(state, "color", WHITE);
  readColors(state, e);
  readStarts(state, e);
  e.soften = readLevel(state, "blend", 255, 0);
  e.scroll = readMilli(state, "scroll", -1000, 1000, 0);
}


namespace {
// One band of stripes: where it starts, in 256ths of a pixel, and its
// color.
struct Band {
  uint32_t start;
  SceneMachineColor color;
};
}  // namespace


/**
 * The bands on a strip this long, sorted, in 256ths of a pixel. Starts stay
 * fractional, not rounded to pixels: a pixel takes the band its middle is
 * in, so 5 bands on 9 pixels are 2, 2, 1, 2 and 2 wide, and 5 on 3 pixels
 * show the 1st, 3rd and 5th colors. A band that starts where a later one
 * does can never show, and is dropped.
 *
 * @param evenly ignore `starts`, and space the bands evenly
 * @returns how many bands there are, at least 1
 */
static uint8_t stripeBands(const SceneMachineEffect &e, uint16_t count,
                           bool wrap, bool evenly, Band *out) {
  uint8_t n = e.colorCount ? e.colorCount : 1;
  bool given = e.startCount && !evenly;
  if (given && e.startCount < n) n = e.startCount;
  uint32_t length = (uint32_t)count * 256;
  for (uint8_t i = 0; i < n; i++) {
    uint32_t start;
    if (!given) {
      start = (uint64_t)i * length / n;
    } else if (e.startIsPercent[i]) {
      start = (uint64_t)e.starts[i] * length / 100000;
    } else {
      start = e.starts[i] >= count ? length : e.starts[i] * 256;
    }
    if (wrap && start >= length) start = 0;   // 100% is the start again
    out[i].start = start;
    out[i].color = e.colorCount ? e.colors[i] : e.color;
  }
  // Sorted by start, keeping the given order where two are equal.
  for (uint8_t i = 1; i < n; i++) {
    Band band = out[i];
    uint8_t j = i;
    while (j > 0 && out[j - 1].start > band.start) {
      out[j] = out[j - 1];
      j--;
    }
    out[j] = band;
  }
  uint8_t kept = 0;
  for (uint8_t i = 0; i < n; i++) {
    if (kept > 0 && out[kept - 1].start == out[i].start) {
      out[kept - 1] = out[i];
    } else {
      out[kept++] = out[i];
    }
  }
  // Without scrolling, a band starting at the very end has no room.
  while (!wrap && kept > 1 && out[kept - 1].start >= length) kept--;
  return kept;
}


/**
 * How far a scrolling pattern has moved by the time ms, in 256ths of a
 * pixel, 0 up to the strip's length: at scroll 1, two strip lengths a
 * second.
 */
static uint32_t scrollOffset(uint32_t ms, int16_t scroll, uint32_t length) {
  uint32_t speed = scroll < 0 ? -scroll : scroll;
  uint64_t moved = (uint64_t)ms * speed * 2 % 1000000;   // millionths
  return moved * length / 1000000;
}


/**
 * One pixel of stripes.
 *
 * With `blend`, colors mix in straight lines between anchors, one for each
 * band: a band's middle, except that without scrolling the anchors are
 * stretched so the first sits on the first pixel and the last on the last.
 * So at blend 1 two colors are an end-to-end gradient, and five even ones
 * on 9 pixels are pure on pixels 0, 2, 4, 6 and 8. Below 1, each mix is
 * squeezed toward the hard edge between the bands, which is all there is
 * at 0.
 */
static SceneMachineColor drawStripes(const SceneMachineEffect &e,
                                     uint32_t ms, uint16_t pixel,
                                     uint16_t count) {
  bool wrap = e.scroll != 0;
  bool evenly = false;
  if (count == 1) {
    // One light: the first color; scrolling, the colors pass through it,
    // as if it were a strip with a pixel for each.
    if (!wrap) return e.colorCount ? e.colors[0] : e.color;
    count = e.colorCount ? e.colorCount : 1;
    pixel = 0;
    evenly = true;
  }
  Band bands[SM_MAX_COLORS];
  uint8_t n = stripeBands(e, count, wrap, evenly, bands);
  uint32_t length = (uint32_t)count * 256;

  // Where this pixel's middle falls in the pattern.
  uint32_t x = (uint32_t)pixel * 256 + 128;
  if (wrap) {
    uint32_t moved = scrollOffset(ms, e.scroll, length);
    x = e.scroll > 0 ? (x + length - moved) % length : (x + moved) % length;
  }

  if (e.soften == 0 || n == 1) {
    // Hard edges: the band this pixel's middle is in. Before the first
    // start is the first band, or, scrolling, the last one wrapping round.
    uint8_t i = 0;
    while (i + 1 < n && bands[i + 1].start <= x) i++;
    if (wrap && x < bands[0].start) i = n - 1;
    return bands[i].color;
  }

  // Each band's anchor: its middle, stretched without scrolling.
  uint32_t anchors[SM_MAX_COLORS];
  for (uint8_t i = 0; i < n; i++) {
    uint32_t lo = (i == 0 && !wrap) ? 0 : bands[i].start;
    uint32_t hi = i + 1 < n ? bands[i + 1].start
                            : (wrap ? length + bands[0].start : length);
    anchors[i] = (lo + hi) / 2;
  }
  if (!wrap) {
    uint32_t first = anchors[0];
    uint32_t span = anchors[n - 1] - first;
    for (uint8_t i = 0; i < n; i++) {
      anchors[i] = 128 + (uint64_t)(anchors[i] - first) * (length - 256) /
                             span;
    }
    if (x <= anchors[0]) return bands[0].color;
    if (x >= anchors[n - 1]) return bands[n - 1].color;
  } else if (x < anchors[0]) {
    x += length;                   // between the last anchor and the first
  }

  // Between anchors k and k + 1, with the hard edge at edge.
  uint8_t k = 0;
  while (k + 1 < n && anchors[k + 1] <= x) k++;
  uint8_t next = (k + 1) % n;
  uint32_t from = anchors[k];
  uint32_t to = k + 1 < n ? anchors[k + 1] : anchors[0] + length;
  uint32_t edge = k + 1 < n ? bands[k + 1].start : bands[0].start + length;
  int64_t span = to - from;
  int64_t into = (int64_t)x - from;
  int64_t edgeAt = (int64_t)edge - from;
  if (edgeAt < 0) edgeAt = 0;
  if (edgeAt > span) edgeAt = span;
  // How far to the next color, 0 to 255: straight from anchor to anchor
  // at blend 1, a step at the edge at 0.
  int64_t amount = (edgeAt * e.soften + (into - edgeAt) * 255) * 255 /
                   (span * e.soften);
  if (amount < 0) amount = 0;
  if (amount > 255) amount = 255;
  return blend(bands[k].color, bands[next].color, amount);
}


const EffectType SceneMachineEffectTools::stripes = {"stripes", readStripes,
                                                     drawStripes};
