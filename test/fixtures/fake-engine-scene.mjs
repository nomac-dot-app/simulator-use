#!/usr/bin/env node
// A stand-in engine that plays a scene: a small phone with a clock of its own (real time), for tests of what a whole
// ui_act call does. FAKE_SCENE names the scene; what the phone did with each input goes to FAKE_LOG, a line each.
//
//   cover    tap "Full screen": a cover slides in; its pixels rest after 80 ms and iOS's transition ends at 520 ms. Until
//            then the cover is read and a tap on its button does nothing to it, as measured on iOS 27.2 (LIM-413).
//            Its way back rests as early, and the cover is in the tree until its transition ends.
//   picker   tap "Pick a contact": nothing moves for 4.5 s while iOS starts the picker's process, then the picker shows.
//   load     tap "Sign in": a spinner for 7 s, past the 4 s the engine waits for a screen to hold still, then the page.
//   sheet    tap "Open": a half sheet whose list goes on below the screen's edge; a drag up in it scrolls it by its length.
//   busy     tap "Sign in": a spinner that never ends.
//   bounce   a list of 40 rows; a drag up past its end leaves it easing back 6 points for EASE_MS after the screen reads
//            still (FAKE_EASE_MS, default 300), as measured on iOS 27.2's iPhone 17 Pro: a tap meanwhile only stops the
//            list, and the row never gets it.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scene = process.env.FAKE_SCENE;
const log = (line) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (x, y, width, height) => ({ x, y, width, height });
const text = (label, y) => ({ role: "AXStaticText", AXLabel: label, enabled: true, frame: frame(16, y, 370, 20) });
const button = (label, y) => ({ role: "AXButton", AXLabel: label, enabled: true, frame: frame(16, y, 370, 40) });
const group = (children, f = frame(0, 0, 402, 874)) => ({ role: "AXGroup", enabled: true, frame: f, children });
const app = (...children) => [{ role: "AXApplication", AXLabel: "Demo", enabled: true, frame: frame(0, 0, 402, 874), children }];

let tappedAt = 0, leftAt = 0, done = false, scrolled = 0;
const since = (t) => (t ? Date.now() - t : Infinity);
const SCENES = {
  cover: {
    tree() {
      const list = group([text(done && since(leftAt) >= 0 ? "Last: cover left" : "Last: nothing", 180), button("Full screen", 400), button("Other", 460)]);
      const cover = group([text("The whole screen", 420), button("Leave it", 470)]);
      return tappedAt && !(leftAt && since(leftAt) >= 520) ? app(list, cover) : app(list);
    },
    tap(y) {
      if (!tappedAt) { if (y >= 400 && y < 440) tappedAt = Date.now(); return 80; }
      if (leftAt || y < 470) return 0;
      const early = since(tappedAt) < 520;
      log(early ? "Leave it: too early, lost" : "Leave it: taken");
      if (!early) { leftAt = Date.now(); done = true; }
      return 80;
    },
    share: 0.4,
  },
  picker: {
    tree() {
      const list = group([text("Last: nothing", 180), button("Pick a contact", 600), button("Other", 660)]);
      if (since(tappedAt) < 4500 || !tappedAt) return app(list);
      return app(list, group([{ role: "AXGroup", AXUniqueId: "PopoverDismissRegion", covers: true, enabled: true, frame: frame(-402, -874, 1206, 2622) }, group([button("Kate Bell", 300)])]));
    },
    tap(y) { if (!tappedAt && y >= 600 && y < 640) tappedAt = Date.now(); else log(`tap at ${y}`); return 0; },
    starting: () => tappedAt && since(tappedAt) < 4500 ? ["ContactsViewService"] : undefined,
    changeAt: () => tappedAt + 4500,
    share: 0.9,
  },
  load: {
    tree() {
      if (!tappedAt) return app(group([button("Sign in", 300)]));
      if (since(tappedAt) < 7000) return app(group([{ role: "AXGenericElement", AXLabel: "Signing in", AXValue: "1", loading: true, enabled: true, frame: frame(120, 400, 160, 50) }]));
      return app(group([button("Edit name", 300)]));
    },
    tap(y) { if (!tappedAt && y >= 300 && y < 340) tappedAt = Date.now(); else log("Edit name: taken"); return 30; },
    loading: () => tappedAt && since(tappedAt) < 7000,
    share: 0.2,
  },
  sheet: {
    tree() {
      const list = group([text("Last: nothing", 180), button("Open", 300)]);
      if (!tappedAt) return app(list);
      const rows = Array.from({ length: 12 }, (_, i) => button(`Row ${i + 1}`, 520 + i * 60 - scrolled));
      return app(list, group([{ role: "AXGroup", AXUniqueId: "PopoverDismissRegion", covers: true, enabled: true, frame: frame(-402, -874, 1206, 2622) }, group(rows, frame(8, 437, 386, 429))]));
    },
    tap(y) { if (!tappedAt) { tappedAt = Date.now(); return 80; } log(`Row ${Math.floor((y + scrolled - 520) / 60) + 1}: taken`); return 80; },
    drag(from, to) {
      const inside = from > 437 + 60 && from < 874 - 30;
      log(inside ? "scrolled in the sheet" : `a drag from ${from} is not in the sheet's list`);
      if (inside) scrolled = Math.max(0, scrolled + from - to);
      return 80;
    },
    share: 0.4,
  },
  busy: {
    tree: () => (tappedAt ? app(group([{ role: "AXGenericElement", AXLabel: "Signing in", AXValue: "1", loading: true, enabled: true, frame: frame(120, 400, 160, 50) }])) : app(group([button("Sign in", 300)]))),
    tap() { tappedAt = Date.now(); return 30; },
    loading: () => tappedAt > 0,
    share: 0.2,
  },
};
// bounce: the rows' place (scrolled), and from when to when the list eases back from past its end, by how much.
const EASE_MS = Number(process.env.FAKE_EASE_MS ?? 300), ROWS = 40, TOP = 120, ROW = 44, VIEW = 874 - 34;
const END = TOP + ROWS * ROW - VIEW;
let easeFrom = 0, lastRow = 0;
const easing = () => since(easeFrom) < EASE_MS;
// What is left of the way back, in points: 6 at first, none at the end.
const easeLeft = () => (easing() ? -6 * Math.min(1, 1 - since(easeFrom) / EASE_MS) : 0);
SCENES.bounce = {
  tree() {
    const rows = Array.from({ length: ROWS }, (_, i) => ({ ...button(`Row ${i + 1}`, 0), frame: frame(16, TOP + i * ROW - scrolled + easeLeft(), 370, 40) }));
    return app(group([text(`Last: ${lastRow ? `row ${lastRow}` : "nothing"}`, 60)], frame(0, 0, 402, 100)), { role: "AXScrollArea", enabled: true, frame: frame(0, 100, 402, 774), children: rows });
  },
  tap(y) {
    const row = Math.floor((y - easeLeft() + scrolled - TOP) / ROW) + 1;
    if (easing()) { log(`Row ${row}: lost, the list was moving`); easeFrom = 0; return 30; }
    log(`Row ${row}: taken`); lastRow = row; return 30;
  },
  drag(from, to) {
    const want = scrolled + from - to;
    scrolled = Math.max(0, Math.min(END, want));
    if (want > END) easeFrom = Date.now() + 200;
    return 200;
  },
  share: 0.6,
};
const phone = SCENES[scene];
const atPoint = (x, y) => {
  let found;
  const walk = (n) => { const f = n.frame; if (f && x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height) found = n; (n.children ?? []).forEach(walk); };
  phone.tree().forEach(walk);
  return found && { ...found, children: undefined };
};

async function settleRead(request) {
  const start = Date.now();
  const tap = request.input?.steps?.[0]?.tap;
  const drag = request.input?.op === "drag" ? request.input : undefined;
  const moves = tap ? phone.tap(tap[1]) : drag ? phone.drag(drag.y1, drag.y2) : 0;
  const timeout = request.timeout_ms;
  if (phone.loading?.()) {
    // Something that came with the input loads: the screen is not still until it has loaded, or the time is up.
    while (phone.loading() && Date.now() - start < timeout) await sleep(20);
    return { changed: true, settled: !phone.loading(), first_change_ms: 20, ...(phone.loading() ? { loading: true } : {}) };
  }
  if (moves) { await sleep(moves + 60); return { changed: true, settled: true, first_change_ms: 20, changed_share: phone.share }; }
  const until = start + request.first_change_ms, change = phone.changeAt?.() ?? 0;
  while (Date.now() < until) {
    if (change >= start && Date.now() >= change) { await sleep(60); return { changed: true, settled: true, first_change_ms: change - start, changed_share: phone.share }; }
    await sleep(10);
  }
  return { changed: false, settled: true, first_change_ms: -1, ...(phone.starting?.() ? { starting: phone.starting() } : {}) };
}

process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  let answer = { ok: true };
  if (request.op === "settle_read") answer = { ok: true, watched: true, reads: 1, dropped: 0, read_ms: [5], ...(await settleRead(request)), tree: phone.tree() };
  else if (request.op === "describe") answer = { ok: true, tree: phone.tree() };
  else if (request.op === "point") answer = { ok: true, element: atPoint(request.x, request.y) };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
