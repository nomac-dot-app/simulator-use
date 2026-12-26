// A screenshot's colours through the engine's encoders (native/engine/Pictures.swift), checked by their Swift test with
// whatever Swift this Mac has: no Simulator and no AXe frameworks needed.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const swiftc = process.platform === "darwin" && spawnSync("xcrun", ["--find", "swiftc"]).status === 0;

test("a screenshot keeps the screen's sRGB bytes in its PNG file and its JPEG, whatever profile the Simulator's picture names", { skip: !swiftc && "no swiftc here" }, () => {
  const engine = fileURLToPath(new URL("../native/engine/", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "su-pictures-"));
  try {
    execFileSync("xcrun", ["swiftc", "-o", join(dir, "pictures-test"), join(engine, "Pictures.swift"), join(engine, "test/pictures/main.swift")], { stdio: "pipe" });
    const out = spawnSync(join(dir, "pictures-test"), { encoding: "utf8" });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /pictures: all checks passed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
