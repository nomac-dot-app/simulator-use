// The engine's screen geometry, screen event line and still counter (native/engine/Geometry.swift, Stills.swift), its layers
// (Layers.swift) and a foldable's SpringBoard (Folds.swift), checked by their Swift tests with whatever Swift this Mac has:
// no Simulator and no AXe frameworks needed.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { render, snapshot } from "../src/look/snapshot.ts";

const swiftc = process.platform === "darwin" && spawnSync("xcrun", ["--find", "swiftc"]).status === 0;

test("the engine turns a screen's buffer, touches and boxes as the guest draws it, tells screen events in the contract's form, and counts stills", { skip: !swiftc && "no swiftc here" }, () => {
  const engine = fileURLToPath(new URL("../native/engine/", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "su-geometry-"));
  try {
    execFileSync("xcrun", ["swiftc", "-o", join(dir, "geometry-test"), join(engine, "Geometry.swift"), join(engine, "Stills.swift"), join(engine, "test/geometry/main.swift")], { stdio: "pipe" });
    const out = spawnSync(join(dir, "geometry-test"), { encoding: "utf8" });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /all checks passed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the engine tells a layer in front from one beside, what is loading, and where another process's screen lies", { skip: !swiftc && "no swiftc here" }, () => {
  const engine = fileURLToPath(new URL("../native/engine/", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "su-layers-"));
  try {
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-o", join(dir, "layers-test"), join(engine, "Tree.swift"), join(engine, "Layers.swift"), join(engine, "test/layers/main.swift")], { stdio: "pipe" });
    const out = spawnSync(join(dir, "layers-test"), [fileURLToPath(new URL("fixtures", import.meta.url))], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /all checks passed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an iPhone Duo's Home screen reads at the screen in use's points, its dock once, whichever way it is folded", { skip: !swiftc && "no swiftc here" }, () => {
  // Trees read from a Duo on iOS 27.2 with what the phone answered at every point of a 20-point grid: Folds.swift turns
  // them as the engine answers them now, and ui_look's text is checked against the screenshots' places.
  const engine = fileURLToPath(new URL("../native/engine/", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "su-folds-"));
  try {
    execFileSync("xcrun", ["swiftc", "-o", join(dir, "folds-test"), ...["Geometry.swift", "Tree.swift", "Folds.swift", "test/folds/main.swift"].map((f) => join(engine, f))], { stdio: "pipe" });
    const out = spawnSync(join(dir, "folds-test"), [fileURLToPath(new URL("fixtures", import.meta.url)), join(dir, "out")], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /folds: all passed/);
    const look = (name: string) => render(snapshot(JSON.parse(readFileSync(join(dir, "out", `${name}.json`), "utf8"))));
    const at = (text: string, name: string): [number, number][] => [...text.matchAll(new RegExp(`"${name}"[^\\n]*?@(\\d+),(\\d+)`, "g"))].map((m) => [Number(m[1]), Number(m[2])]);
    const near = (got: [number, number][], [wx, wy]: readonly [number, number]) => got.some(([x, y]) => Math.abs(x - wx) <= 3 && Math.abs(y - wy) <= 3);

    // Open: two pages of icons on the inner screen, the dock a strip at its right (Safari drawn at 903,348).
    const open = look("duo-open-home");
    assert.doesNotMatch(open, /Something is in front/, open);
    assert.deepEqual(at(open, "Safari"), [[903, 348]], open);
    assert.equal(at(open, "Messages").length, 1, open);
    for (const [name, x, y] of [["Calendar", 500, 291], ["Photos", 588, 291], ["Health", 500, 389], ["Settings", 764, 389]] as const) {
      assert.ok(near(at(open, name), [x, y]), `${name} near ${x},${y}:\n${open}`);
    }
    // Book: the same screen, its pages placed as the half-open phone draws them.
    const book = look("duo-book-home");
    assert.doesNotMatch(book, /Something is in front/, book);
    assert.deepEqual(at(book, "Safari"), [[903, 348]], book);
    assert.ok(near(at(book, "Settings"), [806, 389]), book);
    // Its small Maps widget was read only at the outer screen's place, and answers no hit: placed beside its page's icons.
    assert.ok(near(at(book, "Maps"), [586, 144]), book);
    // Closed: the outer screen's Home screen, its dock once (the inner screen's was listed beside it).
    const closed = look("duo-closed-home");
    assert.doesNotMatch(closed, /Something is in front/, closed);
    assert.deepEqual(at(closed, "Safari"), [[418, 352]], closed);
    assert.equal(at(closed, "Messages").length, 1, closed);
    assert.ok(near(at(closed, "Settings"), [321, 392]), closed);
    // The App Switcher's cards on the inner screen, as drawn (they were in the panel's unturned points).
    const switcher = look("duo-open-switcher");
    assert.ok(near(at(switcher, "Settings"), [475, 328]), switcher);

    // A phone Mac's fresh Duo (m7, December 25, 2026): no widget on the second page, whose icons start at the top, and the
    // widgets drawn blank for the first minute open (a placeholder later: the half-open read). Open and half open listed
    // only the dock under "Something is in front": the next page's icons, off the screen, stretched the Home screen's box
    // over the dock's strip, and the widgets' own redacted text was taken for something in front of them.
    const fresh = spawnSync(join(dir, "folds-test"), [fileURLToPath(new URL("fixtures/duo-phone-mac", import.meta.url)), join(dir, "fresh")], { encoding: "utf8" });
    assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
    assert.match(fresh.stdout, /folds: all passed/);
    const freshLook = (name: string) => render(snapshot(JSON.parse(readFileSync(join(dir, "fresh", `${name}.json`), "utf8"))));
    for (const [posture, x] of [["open", 0], ["book", 42]] as const) {
      const home = freshLook(`duo-${posture}-home`);
      assert.doesNotMatch(home, /Something is in front/, home);
      assert.deepEqual(at(home, "Safari"), [[903, 348]], home);
      assert.equal(at(home, "Messages").length, 1, home);
      // Where the screenshot draws them: the icons from the top of the right page, the widgets on the left.
      for (const [name, ix, iy] of [["Photos", 588, 95], ["News", 764, 95], ["Health", 500, 193], ["Settings", 764, 193], ["Calendar", 238, 144], ["Reminders", 150, 340], ["Batteries", 326, 340]] as const) {
        const wx = ix < 450 ? ix - (posture === "book" ? 10 : 0) : ix + x;
        assert.ok(near(at(home, name), [wx, iy]), `${posture}: ${name} near ${wx},${iy}:\n${home}`);
      }
    }
    const freshMenu = freshLook("duo-open-home-menu");
    assert.ok(near(at(freshMenu, "Edit Home Screen"), [674, 268]), freshMenu);
    assert.ok(near(at(freshMenu, "Remove App"), [674, 310]), freshMenu);
    for (const hidden of ["Health", "Siri", "Reminders", "Batteries"]) assert.equal(at(freshMenu, hidden).length, 0, freshMenu);
    const freshClosed = freshLook("duo-closed-home");
    assert.doesNotMatch(freshClosed, /Something is in front/, freshClosed);
    assert.deepEqual(at(freshClosed, "Safari"), [[418, 352]], freshClosed);
    assert.ok(near(at(freshClosed, "Settings"), [321, 194]), freshClosed);
    assert.ok(near(at(freshLook("duo-open-switcher"), "Settings"), [476, 328]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
