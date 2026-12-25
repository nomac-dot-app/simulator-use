// Whole ui_act calls against a stand-in phone (fixtures/fake-engine-scene.mjs), and what their steps send.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { closeEngines } from "../src/engine/native.ts";
import type { Element, Snapshot } from "../src/look/snapshot.ts";
import { act, sweepOn, typedInto } from "../src/tools/ui-act.ts";
import { restoreEnv } from "./env.ts";

async function play(scene: string, steps: string[], age = 0): Promise<{ text: string; isError?: boolean; log: string[]; ms: number }> {
  const dir = mkdtempSync(join(tmpdir(), "ui-act-test-"));
  const log = join(dir, "log"), saved = { ...process.env }, udid = `SCENE-${scene}-${Math.random().toString(36).slice(2)}`;
  Object.assign(process.env, { SIMULATOR_USE_ENGINE: new URL("fixtures/fake-engine-scene.mjs", import.meta.url).pathname, FAKE_SCENE: scene, FAKE_LOG: log, SIMULATOR_USE_STATE_DIR: dir, SIMULATOR_USE_KEYBOARD: "ios" });
  try {
    const started = Date.now();
    const result = await act(udid, "iPhone 17 Pro (iOS 27.2)", steps, started - age);
    return { text: String(result.text), ...(result.isError ? { isError: true } : {}), log: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [], ms: Date.now() - started };
  } finally {
    closeEngines(udid);
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a tap on a screen that just came in waits for iOS's transition to end, and the screen that left is not read", async () => {
  // LIM-413: the cover was still and read at 0.4 s, and taps up to 0.52 s after the first were lost.
  const { text, isError, log } = await play("cover", ['tap "Full screen"', 'tap "Leave it"']);
  assert.equal(isError, undefined, text);
  assert.deepEqual(log, ["Leave it: taken"]);
  // The cover was in the tree until its way back had ended: the answer is the screen behind it.
  assert.match(text, /"Last: cover left"/);
  assert.doesNotMatch(text, /no visible change|The whole screen/);
});

test("a screen iOS starts another process for is waited for while that starts, and its absence is not called no change", async () => {
  // LIM-410: the contact picker shows 2 to 5 s after the tap, with nothing moving meanwhile.
  const { text, isError, ms } = await play("picker", ['tap "Pick a contact"']);
  assert.equal(isError, undefined, text);
  assert.match(text, /button "Kate Bell"/);
  assert.ok(ms < 6_500, `answered once it showed, in ${ms} ms`);
  // What the picker leaves in sight is not listed, as it takes no touch, and still there for a step that waits for it.
  const beside = await play("picker", ['tap "Pick a contact"', 'wait "Last: nothing" 1', 'gone "Last: nothing" 1']);
  assert.match(beside.text, /^Step 3 \(gone "Last: nothing" 1\) failed: "Last: nothing" was still there after 1 s/);
  assert.doesNotMatch(beside.text, /text "Last: nothing"/);
});

test("a step whose target comes after a load longer than the settle waits for it while something loads", async () => {
  // LIM-409: "Sign in" loads for 7 s; the next step gave up 2 s after the wait for a still screen had.
  const { text, isError, log } = await play("load", ['tap "Sign in"', 'tap "Edit name"']);
  assert.equal(isError, undefined, text);
  assert.deepEqual(log, ["Edit name: taken"]);
});

test("a row of a half sheet below its edge is scrolled to inside the sheet", async () => {
  const { text, isError, log } = await play("sheet", ['tap "Open"', 'tap "Row 9"']);
  assert.equal(isError, undefined, text);
  assert.equal(log.at(-1), "Row 9: taken");
  assert.ok(log.slice(0, -1).every((l) => l === "scrolled in the sheet") && log.length >= 2, log.join("\n"));
});

test("a row scrolled to at a list's end is tapped once the list has come to rest, not while it eases back", async () => {
  // A list dragged past its end eases back by fractions of a point after its pixels rest: a tap then only stopped it, and
  // a tap right after `scroll down until` reached the end was lost 6 times in 12 on iOS 27.2 (December 25, 2026).
  const until = await play("bounce", ['scroll down until "Row 40"', 'tap "Row 40"']);
  assert.equal(until.isError, undefined, until.text);
  assert.deepEqual(until.log, ["Row 40: taken"]);
  assert.match(until.text, /"Last: row 40"/);
  // A plain scroll that reaches the end, then a tap: the tap waits the same way.
  const plain = await play("bounce", ["scroll down", "scroll down", 'tap "Row 40"']);
  assert.equal(plain.isError, undefined, plain.text);
  assert.deepEqual(plain.log, ["Row 40: taken"]);
  // A row reached by the tap's own scroll (just off screen), the same.
  const reached = await play("bounce", ["scroll down", 'tap "Row 40"']);
  assert.equal(reached.isError, undefined, reached.text);
  assert.deepEqual(reached.log, ["Row 40: taken"]);
});

test("a list that does not move after a scroll costs one short look before the tap", async () => {
  // No easing at all: the frame reads the same at once, and the wait is one gap (150 ms) and two point reads.
  const still = await play("bounce", ['scroll down until "Row 20"', 'tap "Row 20"']);
  assert.equal(still.isError, undefined, still.text);
  assert.deepEqual(still.log, ["Row 20: taken"]);
  assert.ok(still.ms < 2_500, `answered in ${still.ms} ms`);
});

test("a target is not waited for past the call's time while something loads", async () => {
  // A call 36 s old, and a spinner that never ends: the target was waited for 10 s more, after the 4 s the tap took.
  const { text, isError, ms } = await play("busy", ['tap "Sign in"', 'tap "Never there"'], 36_000);
  assert.equal(isError, true);
  assert.match(text, /Step 2 \(tap "Never there"\) failed/);
  assert.ok(ms < 9_500, `ended after ${ms} ms`);
});

const snap = (elements: Element[] = []): Snapshot => ({ app: "Demo", elements, tabs: [], keyboard: false, hidden: { above: 0, below: 0, left: 0, right: 0 }, unreadable: [], screen: { x: 0, y: 0, width: 402, height: 874 } });
const ends = (args: string[]) => ["--start-x", "--start-y", "--end-x", "--end-y"].map((name) => Number(args[args.indexOf(name) + 1]));

test("a swipe or a scroll at a point or on a small control goes from there across the screen, as far as it goes", () => {
  // LIM-414: a picker's wheel (a point), a chip 60 points wide, a sheet's grabber.
  assert.deepEqual(ends(sweepOn({ x: 201, y: 743 }, snap(), "up", false)), [201, 743, 201, 219]);
  assert.deepEqual(ends(sweepOn({ x: 201, y: 425 }, snap(), "down", false)), [201, 425, 201, 870]);
  const chip: Element = { kind: "button", label: "Chip 3", x: 200, y: 400, frame: { x: 170, y: 384, width: 60, height: 32 } };
  assert.deepEqual(ends(sweepOn({ element: chip, x: 200, y: 400 }, snap([chip]), "left", true)), [200, 400, 19, 400]);
  assert.deepEqual(ends(sweepOn({ element: chip, x: 200, y: 400 }, snap([chip]), "up", true)), [200, 400, 200, 138]);
});

test("a swipe across an element with room for it stays inside it", () => {
  const row: Element = { kind: "cell", label: "Swipe me", x: 201, y: 300, frame: { x: 16, y: 274, width: 370, height: 52 } };
  assert.deepEqual(ends(sweepOn({ element: row, x: 201, y: 300 }, snap([row]), "left", false)), [331, 300, 72, 300]);
});

test("typed text is found in the field it went into when a key has moved the focus", () => {
  // LIM-415: fill "First name", key return (the app focuses "Email"), type an address.
  const field = (id: string, value: string, y: number, kind = "textfield"): Element => ({ kind, id, label: id, value, x: 201, y, frame: { x: 16, y: y - 20, width: 370, height: 40 } });
  const before = [field("first", "Anna", 200), field("email", "", 260), field("password", "•••", 320, "securefield")];
  const after = [field("first", "Anna", 200), field("email", "anna@example.com", 260), field("password", "•••", 320, "securefield")];
  assert.equal(typedInto(before, after, "anna@example.com")?.id, "email");
  assert.equal(typedInto(before, before, "Anna"), undefined, "a field that held it before did not get it");
  assert.equal(typedInto(before, [before[0]!, before[1]!, field("password", "•••••", 320, "securefield")], "ab")?.id, "password");
  // Fields without ids, in a form the keyboard has scrolled: the second is still the second.
  const plain = (value: string, y: number): Element => ({ kind: "textfield", value, x: 201, y, frame: { x: 16, y: y - 20, width: 370, height: 40 } });
  assert.equal(typedInto([plain("a", 500), plain("", 560)], [plain("a", 300), plain("hello", 360)], "hello")?.y, 360);
});
