// Only native window geometry lives here. Product/view state remains in the extension.
const valid = b => b && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(b[k])) && b.width > 0 && b.height > 0;
function reachable(bounds, displays) {
  return valid(bounds) && displays.some(({ workArea: f }) =>
    Math.min(bounds.x + bounds.width, f.x + f.width) - Math.max(bounds.x, f.x) >= Math.min(120, bounds.width) &&
    Math.min(bounds.y + bounds.height, f.y + f.height) - Math.max(bounds.y, f.y) >= Math.min(80, bounds.height));
}
function clamp(bounds, frame) {
  const width = Math.max(1, Math.min(valid(bounds) ? bounds.width : 1100, frame.width));
  const height = Math.max(1, Math.min(valid(bounds) ? bounds.height : 800, frame.height));
  return { x: Math.round(Math.max(frame.x, Math.min(valid(bounds) ? bounds.x : frame.x, frame.x + frame.width - width))),
    y: Math.round(Math.max(frame.y, Math.min(valid(bounds) ? bounds.y : frame.y, frame.y + frame.height - height))),
    width: Math.round(width), height: Math.round(height) };
}
// A window's first size, as its extension names it: whole pixels within sensible bounds, else nothing.
function firstSize(size) {
  const width = Math.round(Number(size?.width)), height = Math.round(Number(size?.height));
  return width >= 320 && width <= 2000 && height >= 200 && height <= 1400 ? { width, height } : undefined;
}
// `size` centred over `around`, kept inside `frame`.
function centered(size, around, frame) {
  return clamp({ x: around.x + (around.width - size.width) / 2, y: around.y + (around.height - size.height) / 2, width: size.width, height: size.height }, frame);
}
// Where the saved display's area is now: the same display identifier, else (macOS can renumber an
// external display after a reconnect) the one connected display with the same work-area size.
function savedDisplay(record, displays) {
  const byId = record?.display !== undefined && displays.find(d => String(d.id) === String(record.display));
  if (byId) return byId;
  const f = record?.frame; if (!valid(f)) return undefined;
  const same = displays.filter(d => d.workArea.width === f.width && d.workArea.height === f.height);
  return same.length === 1 ? same[0] : undefined;
}
const overlap = (b, f) => Math.max(0, Math.min(b.x + b.width, f.x + f.width) - Math.max(b.x, f.x)) * Math.max(0, Math.min(b.y + b.height, f.y + f.height) - Math.max(b.y, f.y));
function restore(record, displays, primary) {
  const bounds = record?.bounds, display = valid(bounds) ? savedDisplay(record, displays) : undefined;
  // The window goes back to the display it was on (a portrait monitor for an Agent's Agent view)
  // when that display is connected, even after the displays were rearranged: same offset inside it.
  if (display && valid(record.frame)) {
    const f = display.workArea;
    // Still mostly on it: kept there, only trimmed to fit when that display became smaller.
    if (overlap(bounds, f) * 2 >= bounds.width * bounds.height) return clamp(bounds, f);
    return clamp({ x: f.x + (bounds.x - record.frame.x), y: f.y + (bounds.y - record.frame.y), width: bounds.width, height: bounds.height }, f);
  }
  // A changed display identifier, scale or work area is not itself a reason to move
  // an accessible owner window. Only an unreachable saved position needs recovery.
  if (reachable(bounds, displays)) {
    const { x, y, width, height } = bounds;
    return { x, y, width, height };
  }
  return clamp(bounds, primary.workArea);
}
// Pinned editor's natural three-region floor: activity48 + sidebar170 + two220 editors.
// Native bounds use window pixels; editor layout dimensions scale with Chromium zoom.
const WORKSPACE_MIN_WIDTH = 48 + 170 + 220 + 220;
function workspaceMinimumWidth(zoom) {
  if (!Number.isFinite(zoom) || zoom <= 0) throw Error('A positive actual editor zoom is required.');
  return Math.ceil(WORKSPACE_MIN_WIDTH * zoom);
}
// The Hierarchy's row-button guard (extension/src/row-guard.js): the pointer has moved once it is
// more than a few pixels from where it was when the rows moved, as a drag begins on macOS; a hand
// resting on a mouse or trackpad during a double click stays within them.
const POINTER_SLOP = 4;
function pointerMoved(from, to, slop = POINTER_SLOP) {
  if (!from || !to || ![from.x, from.y, to.x, to.y].every(Number.isFinite)) return true;
  return Math.hypot(to.x - from.x, to.y - from.y) > slop;
}
module.exports = { valid, reachable, clamp, restore, savedDisplay, firstSize, centered, workspaceMinimumWidth, pointerMoved, POINTER_SLOP };
