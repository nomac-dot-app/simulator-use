// An iPhone app turned to landscape on an upright phone (native/engine/Turn.swift): reads of one app on iOS 27.2's iPhone 17
// Pro, its page turned right, turned left and kept upright, with what the phone answered at every point of a 20-point grid
// of the panel. The engine's part is checked by its Swift test with whatever Swift this Mac has (no Simulator, no AXe
// frameworks); the look's text from the trees as the engine answers them.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type AxNode, render, snapshot } from "../src/look/snapshot.ts";

const swiftc = process.platform === "darwin" && spawnSync("xcrun", ["--find", "swiftc"]).status === 0;
const device = "iPhone 17 Pro (iOS 27.2)";
const fixture = (name: string): AxNode[] => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), "utf8")).tree;
const TURNED = "This app is turned to landscape on an upright phone: positions are as the app is drawn, as in a screenshot.";
/** The page turned either way, as the engine answers it: the app's own points, which taps now reach. */
const LANDSCAPE = [
  `A19 · Landscape · ${device}`,
  TURNED,
  'back "A19" #BackButton @60,46',
  'text "Last: nothing" #last @437,88',
  'button "Far left" @105,111',
  'button "Middle" @432,111',
  'button "Far right" @764,111',
  'slider "Wide" #wide ="0.2" @437,147',
  'text "Wide is 20" @437,179',
  'textfield "Wide name" @437,217',
  'button "Wide row 1" @437,260',
  'button "Wide row 2" @437,304',
  'button "Wide row 3" @437,349',
  'button "Wide row 4" @437,392',
  "scroll: 25 below",
].join("\n");

test("the engine finds an app's turn on an upright iPhone, and a tap by label lands on its element either way", { skip: !swiftc && "no swiftc here" }, () => {
  const engine = fileURLToPath(new URL("../native/engine/", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "su-turn-"));
  try {
    execFileSync("xcrun", ["swiftc", "-o", join(dir, "turn-test"), ...["Geometry.swift", "Tree.swift", "Turn.swift", "test/turn/main.swift"].map((f) => join(engine, f))], { stdio: "pipe" });
    const out = spawnSync(join(dir, "turn-test"), [fileURLToPath(new URL("fixtures", import.meta.url)), join(dir, "out")], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /turn: all passed/);
    const look = (name: string) => render(snapshot(JSON.parse(readFileSync(join(dir, "out", `${name}.json`), "utf8"))), { device });
    // Turned right and turned left the page reads alike, in the app's own points; no window is spoken of.
    assert.equal(look("turn-right"), LANDSCAPE);
    assert.equal(look("turn-left"), LANDSCAPE);
    // Upright, nothing changes: the panel's points, and no word of a turn.
    const upright = look("turn-upright");
    assert.doesNotMatch(upright, /turned|window/);
    assert.match(upright, /^button "Far right" @354,149$/m);
    assert.doesNotMatch(look("turn-list"), /turned|window/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the look of an app turned to landscape: one line says so, and its positions are as drawn", () => {
  const right = fixture("turn-right");
  right[0]!.turned = 270;
  assert.equal(render(snapshot(right), { device }), LANDSCAPE);
  assert.equal(snapshot(right).turned, 270);
  // The same read before the fix: the app across the screen was taken for a window that could not be placed.
  const before = fixture("turn-right");
  before[0]!.placement = "unknown";
  before[0]!.display = { width: 402, height: 874 };
  assert.match(render(snapshot(before), { device }), /could not be measured/);
  assert.doesNotMatch(render(snapshot(before), { device }), /turned/);
  // An upright app has no such line.
  assert.doesNotMatch(render(snapshot(fixture("turn-upright")), { device }), /turned/);
});
