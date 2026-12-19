import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { build, buildWork, failedCommands, whyFailed, type BuildResult, type Project } from "../src/engine/xcode.ts";

/** A build by a stand-in xcodebuild that does what script says on its run number $n; it counts as hung after hungMs. */
async function buildWith(script: string, hungMs = 1200, action: "build" | "test" = "build", cancelOn?: string): Promise<{ result: BuildResult; runs: number; lines: string[] }> {
  const bin = mkdtempSync(join(tmpdir(), "su-hung-"));
  const runs = join(bin, "runs"), lines: string[] = [];
  let cancel: (() => void) | undefined;
  writeFileSync(join(bin, "xcodebuild"), `#!/bin/bash
echo run >> "${runs}"; n=$(($(wc -l < "${runs}")))
mkfifo "${bin}/never$n"; exec 3<>"${bin}/never$n"
begin() { echo "Build description signature: 77d399584a46e3e1e33b2368a952f031"; }
silent() { read -t "$1" x <&3; } # it waits, as nothing it started does
hang() { silent 600; }
${script}
`);
  chmodSync(join(bin, "xcodebuild"), 0o755);
  const before = { PATH: process.env.PATH, SIMULATOR_USE_CACHE_DIR: process.env.SIMULATOR_USE_CACHE_DIR, SIMULATOR_USE_BUILD_HUNG_MS: process.env.SIMULATOR_USE_BUILD_HUNG_MS };
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, SIMULATOR_USE_CACHE_DIR: join(bin, "cache"), SIMULATOR_USE_BUILD_HUNG_MS: String(hungMs) });
  try {
    const project = { kind: "project", path: join(bin, "App.xcodeproj"), name: "App", dir: bin } as Project;
    const result = await build(project, "App", "UDID", { action, onCancel: (c) => (cancel = c), onLine: (line) => { lines.push(line); if (line === cancelOn) cancel?.(); } });
    return { result, runs: readFileSync(runs, "utf8").trim().split("\n").length, lines };
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

// LIM-408: Xcode 27.2's build service waited on its own queues for good, and the job of a customer's build never ended.
test("a build Xcode stopped working on is ended and started again, and goes on from what was built", { timeout: 30_000 }, async () => {
  const { result, runs, lines } = await buildWith(`begin; if [ $n -eq 1 ]; then echo "CompileSwift one"; hang; fi\necho "CompileSwift two"; exit 0`);
  assert.equal(result.ok, true);
  assert.equal(runs, 2);
  assert.equal(result.restarts, 1);
  assert.ok(result.ms >= 1200, "its time counts the run that hung too");
  assert.ok(lines.some((l) => /started again from where it was/.test(l)), lines.join("\n"));
});

test("one that hangs every time ends with the reason, after four more starts", { timeout: 30_000 }, async () => {
  const { result, runs } = await buildWith(`begin; echo "CompileSwift $n"; hang`, 800);
  assert.equal(result.ok, false);
  assert.equal(result.hung, true);
  assert.equal(runs, 5);
  assert.match(await whyFailed(result), /^Xcode stopped working on it 5 times, each after it was started again .*What it built is kept\.\nNext: run it again/);
});

test("a build that is silent while something it started is at work is left alone, as is one that was cancelled", { timeout: 30_000 }, async () => {
  const quiet = await buildWith(`begin; sleep 3; exit 0`, 800);
  assert.deepEqual([quiet.result.ok, quiet.runs, quiet.result.restarts], [true, 1, undefined]);
  const cancelled = await buildWith(`begin; echo "CompileSwift one"; hang`, 2000, "build", "CompileSwift one");
  assert.deepEqual([cancelled.result.ok, cancelled.runs, cancelled.result.hung], [false, 1, undefined]);
});

test("what is silent for long is left alone before the build began (packages being fetched) and once its tests started", { timeout: 30_000 }, async () => {
  const fetching = await buildWith(`silent 2; begin; exit 0`, 400);
  assert.deepEqual([fetching.result.ok, fetching.runs], [true, 1]);
  const tests = await buildWith(`begin; echo "Testing started"; silent 2; exit 0`, 400, "test");
  assert.deepEqual([tests.result.ok, tests.runs], [true, 1]);
});

test("a build's work is the processor time of Xcode's service and compilers, and unknown while anything else runs", () => {
  const ps = `    1     0  10:00.00 /sbin/launchd
  100     1   0:00.01 /usr/sbin/taskpolicy
  101   100   0:07.50 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild
  102   101   1:10.25 /Applications/Xcode.app/Contents/SharedFrameworks/SwiftBuild.framework/Versions/A/PlugIns/SWBBuildService.bundle/Contents/MacOS/SWBBuildService
  200     1   9:00.00 /Applications/Other App.app/Contents/MacOS/Other App`;
  assert.equal(buildWork(ps, 100)!.toFixed(2), "77.76");
  assert.equal(buildWork(`${ps}\n  103   102   0:10.10 /Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend`, 100)!.toFixed(2), "87.86");
  assert.equal(buildWork(`${ps}\n  103   102   0:00.10 /bin/sh\n  105   103   0:00.10 /usr/bin/curl`, 100), undefined, "a script may wait for a server");
  assert.equal(buildWork(`${ps}\n  103   102   0:00.10 /Applications/Xcode.app/Contents/Developer/usr/bin/actool`, 100), undefined, "its daemon does the work, and is no child of the build");
  assert.equal(buildWork(`${ps}\n  104   102   0:00.00 <defunct>`, 100)!.toFixed(2), "77.76", "a compiler that ended is no work");
  assert.equal(buildWork(ps, 999), undefined);
  assert.equal(buildWork("  7 1 1-02:00:10 xcodebuild", 7), 93_610);
});

test("a failure with no error lines names what the failed commands printed, not the log's last warnings", async () => {
  const log = `SwiftExplicitDependencyGeneratePcm arm64 /w/SDK/Matter-3Q.pcm (in target 'A' from project 'P')
    cd /w/src
    builtin-swiftTaskExecution -- clang
<module-includes>:1: module map said this
Killed: 9

CompileC /w/ok.o (in target 'A' from project 'P')
    cd /w/src

warning: 'HANetworking' is missing a dependency on 'PromiseKit'
** BUILD FAILED **


The following build commands failed:
	SwiftExplicitDependencyGeneratePcm arm64 /w/SDK/Matter-3Q.pcm
	CompileC /w/ok.o
	Building project HomeAssistant with scheme App-Debug and configuration Debug
(3 failures)
`;
  assert.deepEqual(failedCommands(log), [
    "SwiftExplicitDependencyGeneratePcm arm64 /w/SDK/Matter-3Q.pcm:", "  <module-includes>:1: module map said this", "  Killed: 9",
    "CompileC /w/ok.o:", "  it printed nothing"]);
  assert.deepEqual(failedCommands("no such list"), []);
  const { result } = await buildWith(`cat <<'LOG'\n${log}LOG\nexit 65`);
  assert.equal(result.ok, false);
  assert.ok(existsSync(result.log));
  assert.match(await whyFailed(result), /^Its failed commands:\nSwiftExplicitDependencyGeneratePcm arm64 \/w\/SDK\/Matter-3Q\.pcm:\n  <module-includes>/);
});
