import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";

import { derivedDataFor, type BuildResult, type Project } from "../src/engine/xcode.ts";
import { buildFailed, testArgs, testRun } from "../src/tools/tests-run.ts";

// tests_run in two halves (December 26, 2026): the build for testing, which writes the scheme's .xctestrun files, then the
// tests for the scheme from what it built (test-without-building). The .xctestrun stays in the run's DerivedData, so hostd's
// copy of the run (simroot's run-copy) has what an lx phone runs, with no second build.

/** A folder's tree: every path and file's bytes. */
function digest(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const n of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, n.name);
      h.update(`${relative(dir, p)}\0`);
      if (n.isDirectory()) walk(p);
      else h.update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
}

/** A test run by a stand-in xcodebuild: each start's arguments kept, one per line of runs; script runs for each start ($n). */
async function runWith(script: string, options: { only?: string[]; cancelOn?: string } = {}): Promise<{ result: BuildResult; starts: string[][]; lines: string[]; project: Project; derived: string; tree: { before: string; after: string } }> {
  const bin = mkdtempSync(join(tmpdir(), "su-split-"));
  const runs = join(bin, "runs"), lines: string[] = [];
  let cancel: (() => void) | undefined;
  writeFileSync(join(bin, "xcodebuild"), `#!/bin/bash
printf '%s\\x1f' "$@" >> "${runs}"; echo >> "${runs}"; n=$(($(wc -l < "${runs}")))
action="\${@: -1}"
dd=""; prev=""; for a in "$@"; do [ "$prev" = "-derivedDataPath" ] && dd="$a"; prev="$a"; done
${script}
`);
  chmodSync(join(bin, "xcodebuild"), 0o755);
  const dir = join(bin, "app");
  mkdirSync(join(dir, "App.xcodeproj"), { recursive: true });
  writeFileSync(join(dir, "App.xcodeproj", "project.pbxproj"), "// the project\n");
  mkdirSync(join(dir, "Sources"));
  writeFileSync(join(dir, "Sources", "App.swift"), "let x = 1\n");
  const before = { PATH: process.env.PATH, SIMULATOR_USE_CACHE_DIR: process.env.SIMULATOR_USE_CACHE_DIR, SIMULATOR_USE_STATE_DIR: process.env.SIMULATOR_USE_STATE_DIR };
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, SIMULATOR_USE_CACHE_DIR: join(bin, "cache"), SIMULATOR_USE_STATE_DIR: join(bin, "state") });
  try {
    const project = { kind: "project", path: join(dir, "App.xcodeproj"), name: "App", dir } as Project;
    const bundle = join(bin, "r.xcresult");
    const treeBefore = digest(dir);
    const result = await testRun(project, "App", "UDID", {
      extra: testArgs(bundle, options.only ?? []),
      onLine: (line) => { lines.push(line); if (line === options.cancelOn) cancel?.(); },
      onCancel: (c) => (cancel = c),
    });
    const starts = existsSync(runs) ? readFileSync(runs, "utf8").split("\n").filter(Boolean).map((l) => l.split("\x1f").filter(Boolean)) : [];
    return { result, starts, lines, project, derived: derivedDataFor(project), tree: { before: treeBefore, after: digest(dir) } };
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** A build for testing that writes the scheme's .xctestrun, and a run of it that passes. */
const PASSES = `
if [ "$action" = "build-for-testing" ]; then
  echo "Build description signature: 77d399584a46e3e1e33b2368a952f031"; echo "SwiftCompile normal arm64 /w/Sources/App.swift"
  mkdir -p "$dd/Build/Products"; echo '<plist version="1.0"><dict><key>__xctestrun_metadata__</key><dict><key>FormatVersion</key><integer>1</integer></dict></dict></plist>' > "$dd/Build/Products/App_iphonesimulator27.2-arm64.xctestrun"
  echo "** TEST BUILD SUCCEEDED **"; exit 0
fi
if [ "$action" = "test-without-building" ]; then
  echo "Test Suite 'All tests' started"; echo "Test Case '-[AppTests.AppTests testOne]' passed (0.010 seconds)."; echo "** TEST EXECUTE SUCCEEDED **"; exit 0
fi
echo "unexpected action $action"; exit 64
`;

const valueOf = (args: string[], flag: string): string => args[args.indexOf(flag) + 1] ?? "";

test("a test run is the build for testing, then its tests: two starts, the run's arguments only on the second", async () => {
  const { result, starts } = await runWith(PASSES, { only: ["AppTests/AppTests/testOne"] });
  assert.equal(result.ok, true, result.tail.join("\n"));
  assert.equal(starts.length, 2);
  const [build, tests] = starts as [string[], string[]];
  assert.equal(build.at(-1), "build-for-testing");
  assert.equal(valueOf(build, "-scheme"), "App");
  assert.equal(valueOf(build, "-destination"), "id=UDID");
  assert.ok(build.includes("-clonedSourcePackagesDirPath"), "the build resolves the packages as a build does");
  for (const flag of ["-resultBundlePath", "-parallel-testing-enabled", "-collect-test-diagnostics"]) assert.ok(!build.includes(flag), `${flag} is the run's, not the build's`);
  assert.ok(!build.some((a) => a.startsWith("-only-testing:")));
  assert.equal(tests.at(-1), "test-without-building");
  // For the scheme, as xcodebuild test runs it: its default plan and its test pre- and post-actions (from the .xctestrun
  // alone xcodebuild ran neither action).
  assert.equal(valueOf(tests, "-scheme"), "App");
  assert.ok(valueOf(tests, "-project").endsWith("App.xcodeproj"));
  assert.ok(!tests.includes("-xctestrun"));
  assert.equal(valueOf(tests, "-destination"), "id=UDID");
  assert.equal(valueOf(tests, "-parallel-testing-enabled"), "NO");
  assert.equal(valueOf(tests, "-collect-test-diagnostics"), "never");
  assert.ok(valueOf(tests, "-resultBundlePath").endsWith("r.xcresult"));
  assert.deepEqual(tests.filter((a) => a.startsWith("-only-testing:")), ["-only-testing:AppTests/AppTests/testOne"]);
  assert.equal(valueOf(build, "-derivedDataPath"), valueOf(tests, "-derivedDataPath"), "both halves in the run's own DerivedData");
});

test("both halves in one log and one time, the cases read as they finish", async () => {
  const { result, lines } = await runWith(PASSES);
  const log = readFileSync(result.log, "utf8");
  assert.match(log, /TEST BUILD SUCCEEDED[\s\S]*TEST EXECUTE SUCCEEDED/);
  assert.match(result.log, /\/test-\d+\.log$/);
  assert.ok(lines.includes("Test Case '-[AppTests.AppTests testOne]' passed (0.010 seconds)."));
  assert.ok(result.ms > 0);
});

test("the .xctestrun the build for testing wrote stays in the run's DerivedData, for the run's copy", async () => {
  const { derived } = await runWith(PASSES);
  assert.deepEqual(readdirSync(join(derived, "Build", "Products")).filter((n) => n.endsWith(".xctestrun")), ["App_iphonesimulator27.2-arm64.xctestrun"]);
});

test("a build for testing that fails never starts the tests: its errors are the answer's, a failed build", async () => {
  const { result, starts } = await runWith(`
echo "Build description signature: 77d399584a46e3e1e33b2368a952f031"
echo "/w/app/Sources/App.swift:2:70: error: cannot find 'labMissingName' in scope"
echo "** TEST BUILD FAILED **"; exit 65
`);
  assert.equal(starts.length, 1);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((e) => [e.line, e.message]), [[2, "cannot find 'labMissingName' in scope"]]);
  assert.equal(buildFailed(result, { total: 0 }), true);
});

test("a cancel during the build for testing ends it, and the tests never start", { timeout: 30_000 }, async () => {
  const { result, starts } = await runWith(`
if [ "$action" = "build-for-testing" ]; then echo "Build description signature: 77d399584a46e3e1e33b2368a952f031"; echo "CompileSwift one"; sleep 20; exit 0; fi
echo "** TEST EXECUTE SUCCEEDED **"; exit 0
`, { cancelOn: "CompileSwift one" });
  assert.equal(result.ok, false);
  assert.equal(starts.length, 1);
});

test("the tests' failure after a good build is the run's, with the build's lines kept in the log", async () => {
  const { result, starts } = await runWith(`
if [ "$action" = "build-for-testing" ]; then mkdir -p "$dd/Build/Products"; echo x > "$dd/Build/Products/App_iphonesimulator27.2-arm64.xctestrun"; echo "** TEST BUILD SUCCEEDED **"; exit 0; fi
echo "Test Suite 'All tests' started"; echo "/w/app/Tests/AppTests.swift:4: error: -[AppTests.AppTests testOne] : XCTAssertEqual failed"; echo "** TEST EXECUTE FAILED **"; exit 65
`);
  assert.equal(starts.length, 2);
  assert.equal(result.ok, false);
  assert.match(readFileSync(result.log, "utf8"), /TEST BUILD SUCCEEDED[\s\S]*TEST EXECUTE FAILED/);
  assert.equal(buildFailed(result, { total: 1 }), false);
});

test("the project's folder is left as it was: both halves write only in the run's DerivedData", async () => {
  const { tree, project } = await runWith(PASSES);
  assert.equal(tree.after, tree.before);
  assert.deepEqual(readdirSync(project.dir).sort(), ["App.xcodeproj", "Sources"]);
});
