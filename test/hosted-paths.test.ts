import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { restoreEnv } from "./env.ts";
import { fmp4 } from "./fixtures/fmp4.ts";
import { hostPath } from "../src/engine/host-paths.ts";
import { closeEngines } from "../src/engine/native.ts";
import { listDevices } from "../src/engine/simctl.ts";
import { setCurrentApp } from "../src/engine/state.ts";
import { findProject, formatIssue } from "../src/engine/xcode.ts";
import { ToolError } from "../src/errors.ts";
import { downloadName, hosted, hostedAnswer, hostedArgs, hostedText, repositoryName, setAnswerWithin, setFolderLimit } from "../src/hosted.ts";
import { callTool, toContent } from "../src/registry.ts";

/**
 * A NoMac phone's host as the customer's tools meet it, every folder with a space in its name: the account's workspace,
 * its build cache, simulator-use's own folder, the phone user's home, and a repository fetched from a git link whose
 * project is "My Demo App" (Sauce Labs' demo app, where a customer's agent found the result bundle's path on December 23).
 */
const base = realpathSync(mkdtempSync(join(tmpdir(), "su host ")));
const workspace = join(base, "nmw ws");
const cache = join(workspace, "cache");
const home = join(base, "pool user");
const state = join(home, "Library", "Developer", "simulator-use");
const checkout = join(workspace, "src", `git_${"a".repeat(32)}`);
const synced = join(workspace, "src", `prj_${"b".repeat(32)}`);
const bin = join(base, "bin");
const udid = "5E55E550-0000-4000-8000-0000000A7E57";
const roots = [workspace, cache, state, home, base];

/** Every text an answer has, as NoMac's customer reads it (hostedAnswer). */
const read = (result: { content: unknown[] }) => hostedAnswer(result).content.map((c) => String((c as { text?: unknown }).text ?? "")).join("\n");
/** A tool's call as a hosted server makes it (src/mcp.ts): its paths as NoMac's API answered them, its answer as the customer reads it. */
const answer = async (tool: string, args: Record<string, unknown> = {}) => read(toContent(await callTool(tool, hostedArgs(tool, args), { waitForJobs: true })));
/** The repository's folder as NoMac's API answers it (sync/git's root). */
const handle = `git_${"a".repeat(32)}`;

/** No folder of the host survives in a text, nor any part of one cut where a space was, nor any user's in /var/folders. */
function noHostPath(text: string, what: string) {
  for (const root of roots) assert.ok(!text.includes(root), `${what} names ${root}:\n${text}`);
  assert.ok(!/su host |nmw ws|pool user|\/var\/folders\//.test(text), `${what} names a part of a host path:\n${text}`);
}

/** The stand-ins: xcodebuild, simctl and xcresulttool (xcrun), the phone's screen stream; and the project's files. */
function stage() {
  for (const dir of [cache, state, bin, join(checkout, ".git"), join(checkout, "My Demo App.xcodeproj"), join(checkout, "My Demo App"), join(checkout, "My Demo AppTests"), synced]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(checkout, ".git", "config"), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/example/my-demo-app.git\n');
  writeFileSync(join(checkout, "My Demo App", "ContentView.swift"), "let x = undefinedName\n");
  writeFileSync(join(checkout, "My Demo AppTests", "LoginTests.swift"), "XCTAssertEqual(1, 2)\n");
  // xcodebuild: the project's one scheme; a test run builds for testing, then writes its result bundle and fails; a build
  // fails on two errors, one in the project and one in a package checked out into the build cache.
  writeFileSync(join(bin, "xcodebuild"), `#!/bin/bash
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case "\${args[$i]}" in
    -list) list=1 ;;
    -derivedDataPath) derived="\${args[$((i + 1))]}" ;;
    -resultBundlePath) bundle="\${args[$((i + 1))]}" ;;
  esac
done
if [ -n "$list" ]; then echo '{"project":{"name":"My Demo App","schemes":["My Demo App"]}}'; exit 0; fi
echo "Build description signature: 77d399584a46e3e1e33b2368a952f031"
if [ "\${args[\${#args[@]} - 1]}" = build-for-testing ]; then echo "** TEST BUILD SUCCEEDED **"; exit 0; fi
echo "CompileSwift normal arm64 $SU_TEST_CHECKOUT/My Demo App/ContentView.swift (in target 'My Demo App' from project 'My Demo App')"
echo "    cd $SU_TEST_CHECKOUT"
if [ -n "$bundle" ]; then
  mkdir -p "$bundle/Data" && echo '<plist/>' > "$bundle/Info.plist" && echo "result" > "$bundle/Data/data.0"
  echo "Testing started"
  echo "Test Case '-[LoginTests testLogin]' failed (0.010 seconds)."
  exit 65
fi
mkdir -p "$derived/SourcePackages/checkouts/Lib/Sources/Lib" && echo "struct Lib {}" > "$derived/SourcePackages/checkouts/Lib/Sources/Lib/Lib.swift"
echo "$SU_TEST_CHECKOUT/My Demo App/ContentView.swift:1:9: error: cannot find 'undefinedName' in scope"
echo "$derived/SourcePackages/checkouts/Lib/Sources/Lib/Lib.swift:1:8: error: a package's own error"
echo "Ld $derived/Build/Products/Debug-iphonesimulator/My Demo App.app/My Demo App normal (in target 'My Demo App' from project 'My Demo App')"
exit 65
`);
  // xcrun: one booted iPhone, and the result bundle's one failed test.
  writeFileSync(join(bin, "xcrun"), `#!/bin/bash
if [ "$1" = simctl ] && [ "$2" = list ]; then echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-27-0":[{"udid":"${udid}","name":"iPhone 17 Pro","state":"Booted","isAvailable":true}]}}'; exit 0; fi
if [ "$1" = xcresulttool ]; then
  case "$4" in
    summary) echo '{"result":"Failed","passedTests":1,"failedTests":1,"skippedTests":0,"totalTestCount":2}' ;;
    tests) echo '{"testNodes":[{"nodeType":"Unit test bundle","name":"My Demo AppTests","children":[{"nodeType":"Test Case","name":"testLogin()","nodeIdentifier":"LoginTests/testLogin()","result":"Failed","children":[{"nodeType":"Failure Message","name":"LoginTests.swift:1: XCTAssertEqual failed: (1) is not equal to (2)"}]}]}]}' ;;
    *) echo '{}' ;;
  esac
  exit 0
fi
exit 0
`);
  chmodSync(join(bin, "xcodebuild"), 0o755);
  chmodSync(join(bin, "xcrun"), 0o755);
  writeFileSync(join(bin, "recording.fmp4"), fmp4(Array.from({ length: 90 }, (_, i) => ({ size: 200 + i, duration: 3000, sync: i % 60 === 0 }))));
  // A crash of the app, where macOS writes it for a user (the phone user's home): its name has the app's spaces.
  const reports = join(home, "Library", "Logs", "DiagnosticReports");
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, "My Demo App-2026-12-23-101010.ips"), `${JSON.stringify({ app_name: "My Demo App", bundleID: "com.example.mydemo", bug_type: "309" })}\n${JSON.stringify({
    captureTime: "2026-12-23 10:10:10.0000 +0000", procPath: `${home}/Library/Developer/CoreSimulator/Devices/${udid}/data/Containers/Bundle/Application/X/My Demo App.app/My Demo App`,
    coalitionName: `com.apple.CoreSimulator.SimDevice.${udid}`, exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" }, faultingThread: 0,
    threads: [{ triggered: true, frames: [{ imageIndex: 0, symbol: "ContentView.body.getter" }] }], usedImages: [{ name: "My Demo App" }] })}`);
}
stage();

/** work with the host's environment set and its workspace configured, as hostd hands a phone over. */
async function onTheHost(work: () => Promise<void>, env: Record<string, string> = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, HOME: home, SIMULATOR_USE_HOSTED: "1", SIMULATOR_USE_STATE_DIR: state, SU_TEST_CHECKOUT: checkout, ...env });
  try {
    await hosted("simulator-use/configure", { workspace, cache_dir: cache });
    await listDevices(true);
    await work();
  } finally {
    closeEngines();
    restoreEnv(saved);
  }
}

test("a hosted phone's tools name no folder of the host, spaces and all", { skip: process.platform !== "darwin", timeout: 60_000 }, async () => {
  await onTheHost(async () => {
    // The customer's case: failing tests, whose result bundle is a folder in a build cache named after the project.
    const tests = await answer("tests_run", { path: handle });
    noHostPath(tests, "tests_run");
    assert.match(tests, /^Tests failed: 1 passed, 1 failed \(2 in [\d.]+ s\)\. Result bundle: file_[a-f0-9]{40}\/tests-\d+\.xcresult\.zip\n/);
    assert.match(tests, /My Demo AppTests\/LoginTests\/testLogin\(\): My Demo AppTests\/LoginTests\.swift:1: XCTAssertEqual failed/);

    // A build that failed: its log (in that folder too) a link, the project's errors relative to it, a package's a link.
    const run = await answer("app_run", { path: handle });
    noHostPath(run, "app_run");
    assert.match(run, /Full log: file_[a-f0-9]{40}\/build-\d+\.log\n/);
    assert.match(run, /^My Demo App\/ContentView\.swift:1:9: error: cannot find 'undefinedName' in scope$/m);
    assert.match(run, /^file_[a-f0-9]{40}\/Lib\.swift:1:8: error: a package's own error$/m);

    // The next call names no project: the last one's, by the repository's own name.
    const again = await answer("app_run");
    noHostPath(again, "app_run from the last call");
    assert.match(again, /^No project given; using My Demo App from the last call \(my-demo-app\)\.\n/);

    // A recording: started; refused while it runs, naming its file, not written yet (no link: the host's folder left
    // out); stopped, with its file as a link.
    assert.match(await answer("screen_record", { action: "start" }), /^Recording iPhone 17 Pro/);
    const twice = await answer("screen_record", { action: "start" });
    noHostPath(twice, "screen_record started twice");
    assert.match(twice, / to …\/[A-F0-9-]{36}\/recording-[\dT-]+Z\.mp4\.\nNext:/);
    const stopped = await answer("screen_record", { action: "stop" });
    noHostPath(stopped, "screen_record stop");
    assert.match(stopped, /^Recorded \d+ s \([\d.]+ MB\): file_[a-f0-9]{40}\/recording-[\dT-]+Z\.mp4$/);

    // The app's crash report, in the phone user's home: read as the customer reads one on their own Mac.
    await setCurrentApp(udid, { bundleId: "com.example.mydemo", executable: "My Demo App" });
    const crashes = await answer("app_logs", { crashes: true });
    noHostPath(crashes, "app_logs crashes");
    assert.match(crashes, /^crash at 2026-12-23 10:10:10\.0000 \+0000 \(~\/Library\/Logs\/DiagnosticReports\/My Demo App-2026-12-23-101010\.ips\)\n/);
  }, { SIMULATOR_USE_ENGINE: new URL("fixtures/stream-engine/simulator-use-engine", import.meta.url).pathname, FAKE_STREAM: "ok", FAKE_STREAM_FILE: join(bin, "recording.fmp4") });
});

/**
 * Every other answer that names a path of the host, written as its tool writes it (each names it with hostPath), and
 * paths no tool named: xcodebuild's own lines, an error's quoted path, a file since removed.
 */
test("every answer that names a host path reads without it: files and folders as links, the rest without the host's folder", { skip: process.platform !== "darwin" }, async (t) => {
  await onTheHost(async () => {
    const derived = join(cache, "DerivedData", "My Demo App-c83b5bc795dc");
    const files = {
      tree: join(state, "tree-5E55E550-1798000000000.json"),
      screenshot: join(state, "screen-5E55E550-1798000000000.png"),
      crash: join(state, "crash-reports", "My Demo App-2026-12-23-101010.ips"),
      pods: join(cache, "logs", "pod-install-1798000000000.log"),
      packages: join(derived, "packages-1798000000000.log"),
      build: join(derived, "build-1798000000000.log"),
      app: join(derived, "Build", "Products", "Debug-iphonesimulator", "My Demo App.app", "Info.plist"),
      storekit: join(checkout, "My Demo App", "Products.storekit"),
    };
    for (const file of Object.values(files)) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "{}");
    }
    const app = join(files.app, "..");
    const userTemp = execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim().replace(/\/$/, "");
    const errorBundle = join(userTemp, `ResultBundle_2026-23-12_10-10-${process.pid}.xcresult`);
    mkdirSync(errorBundle, { recursive: true });
    writeFileSync(join(errorBundle, "Info.plist"), "<plist/>");
    t.after(() => rmSync(errorBundle, { recursive: true, force: true }));
    const cases: Array<[string, string, RegExp]> = [
      ["ui_look full", `iPhone 17 Pro (iOS 27.0)\nfull tree: ${hostPath(files.tree)}`, /\nfull tree: file_[a-f0-9]{40}\/tree-5E55E550-1798000000000\.json$/],
      ["ui_look screenshot_file", `iPhone 17 Pro (iOS 27.0)\nscreenshot file: ${hostPath(files.screenshot)}`, /\nscreenshot file: file_[a-f0-9]{40}\/screen-5E55E550-1798000000000\.png$/],
      ["app_logs crashes on the host", `crash at 2026-12-23 10:10:10 (${hostPath(files.crash)})\nEXC_BREAKPOINT`, /^crash at 2026-12-23 10:10:10 \(file_[a-f0-9]{40}\/My_Demo_App-2026-12-23-101010\.ips\)\n/],
      ["pod install failed", `pod install failed after 3.0 s. Full log: ${hostPath(files.pods)}\n[!] Unable to find a specification`, /Full log: file_[a-f0-9]{40}\/pod-install-1798000000000\.log\n/],
      ["packages failed", `Fetching the project's Swift packages failed after 9.0 s. Full log: ${hostPath(files.packages)}\nfatal: repository not found`, /Full log: file_[a-f0-9]{40}\/packages-1798000000000\.log\n/],
      ["job_status", `Build and run My Demo App: building, 50 s so far (job_1).\nLast lines:\nCompileSwift normal arm64 ${checkout}/My Demo App/ContentView.swift (in target 'My Demo App' from project 'My Demo App')\nLd ${derived}/Build/Products/Debug-iphonesimulator/My Demo App.app/My Demo App normal\nWriteAuxiliaryFile ${derived}/Build/Intermediates.noindex/My Demo App.build/all-product-headers.yaml\nFull log: ${hostPath(files.build)}\nNext: job_status again, or job_cancel.`,
        /^CompileSwift normal arm64 My Demo App\/ContentView\.swift \(in target 'My Demo App'.*\nLd …\/DerivedData\/My Demo App-c83b5bc795dc\/Build\/Products\/Debug-iphonesimulator\/My Demo App\.app\/My Demo App normal\nWriteAuxiliaryFile …\/DerivedData\/My Demo App-c83b5bc795dc\/Build\/Intermediates\.noindex\/My Demo App\.build\/all-product-headers\.yaml\nFull log: file_[a-f0-9]{40}\/build-1798000000000\.log\n/m],
      ["app_control install", `Could not install ${hostPath(app)}: it needs iOS 28.0 (its deployment target) and this Simulator runs iOS 27.0.`, /^Could not install file_[a-f0-9]{40}\/My_Demo_App\.app\.zip: it needs iOS 28\.0/],
      ["app_control storekit", `com.example.mydemo now uses ${hostPath(files.storekit)} for StoreKit.`, /^com\.example\.mydemo now uses My Demo App\/Products\.storekit for StoreKit\.$/],
      ["a compiler error outside the project", formatIssue({ file: hostPath(join(derived, "SourcePackages", "checkouts", "Lib", "Sources", "Lib", "Gone.swift")), line: 3, column: 1, severity: "error", message: "no such module" }, checkout), /^…\/DerivedData\/My Demo App-c83b5bc795dc\/SourcePackages\/checkouts\/Lib\/Sources\/Lib\/Gone\.swift:3:1: error: no such module$/],
      ["a quoted path in an error", `app_run failed: ENOENT: no such file or directory, open '${derived}/Build/missing file.json'`, /, open '…\/DerivedData\/My Demo App-c83b5bc795dc\/Build\/missing file\.json'$/],
      ["a file since removed", `A recording that is gone: ${join(state, "recording-gone.mp4")}.`, /^A recording that is gone: …\/recording-gone\.mp4\.$/],
      ["the phone's own files", `Documents: ${home}/Library/Developer/CoreSimulator/Devices/${udid}/data/Documents`, /^Documents: ~\/Library\/Developer\/CoreSimulator\/Devices\/[A-F0-9-]+\/data\/Documents$/],
      ["a synced project", `${synced} does not exist.\n${synced}/Sources/App.swift:3:1: error: x`, /^\. does not exist\.\nSources\/App\.swift:3:1: error: x$/],
      ["an upload", `Could not install ${join(workspace, "src", `upload_${"c".repeat(32)}`)}/Demo.app: no Info.plist`, /^Could not install Demo\.app: no Info\.plist$/],
      // xcodebuild's result bundle of a run that failed before building, in the phone user's temporary folder in
      // /var/folders (as xcodebuild writes it, without /private): a link; one since removed, and any other user's
      // folder there, without the folder.
      ["xcodebuild's error result bundle", `xcodebuild: error: Unable to find a destination matching the provided destination specifier.\nWriting error result bundle to ${errorBundle}`, /\nWriting error result bundle to file_[a-f0-9]{40}\/ResultBundle_2026-23-12_10-10-\d+\.xcresult\.zip$/],
      ["a result bundle since removed", `Writing error result bundle to ${userTemp}/ResultBundle_gone.xcresult`, /^Writing error result bundle to …\/ResultBundle_gone\.xcresult$/],
      ["another user's cache", `/private/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/C/clang/ModuleCache/3J/Foundation-1.pcm: error: module file out of date`, /^…\/C\/clang\/ModuleCache\/3J\/Foundation-1\.pcm: error: module file out of date$/],
      ["another user's temporary file", `cp: /var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T/TemporaryItems/x y.txt: Permission denied`, /^cp: …\/T\/TemporaryItems\/x y\.txt: Permission denied$/],
    ];
    for (const project of [join(checkout, "Missing Folder"), join(cache, "Not A Project")]) {
      if (project.startsWith(cache)) mkdirSync(project, { recursive: true });
      try {
        await findProject(project);
        assert.fail(`${project} has a project`);
      } catch (error) {
        assert.ok(error instanceof ToolError, String(error));
        cases.push([`findProject ${project.slice(base.length)}`, error.toText(), project.startsWith(cache) ? /^No Xcode project in file_[a-f0-9]{40}\/Not_A_Project\.zip\./ : /^Missing Folder does not exist\./]);
      }
    }
    for (const [what, text, want] of cases) {
      const out = hostedText(text);
      noHostPath(out, what);
      assert.match(out, want, what);
    }

    // The error result bundle downloads like any other folder an answer names.
    const id = /file_[a-f0-9]{40}/.exec(hostedText(`Writing error result bundle to ${errorBundle}`))![0];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      await new Response(init?.body).arrayBuffer();
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    try {
      const got = (await hosted("simulator-use/get", { id: `get_${"8".repeat(40)}`, file: id, url: "https://r2.example.test/put" })) as Record<string, unknown>;
      assert.equal(got.state, "done", JSON.stringify(got));
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test("a folder an answer names downloads as a zip that unpacks to it, links kept as links; the host's own folders never", { skip: process.platform !== "darwin" }, async () => {
  await onTheHost(async () => {
    const bundle = join(cache, "DerivedData", "My Demo App-c83b5bc795dc", "Results", "tests-1798000000000.xcresult");
    mkdirSync(join(bundle, "Data"), { recursive: true });
    writeFileSync(join(bundle, "Info.plist"), "<plist/>");
    writeFileSync(join(bundle, "Data", "data.0~a b"), "result data");
    symlinkSync("/etc/hosts", join(bundle, "Data", "outside"));
    const out = hostedText(`Result bundle: ${hostPath(bundle)}`);
    const id = /^Result bundle: (file_[a-f0-9]{40})\/tests-1798000000000\.xcresult\.zip$/.exec(out)?.[1];
    assert.ok(id, out);

    const realFetch = globalThis.fetch;
    const sent: Buffer[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(Buffer.from(await new Response(init?.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    try {
      const got = (await hosted("simulator-use/get", { id: `get_${"5".repeat(40)}`, file: id, url: "https://r2.example.test/put" })) as Record<string, unknown>;
      assert.equal(got.state, "done", JSON.stringify(got));
      assert.equal(got.size, sent[0]!.length);
      const unpacked = mkdtempSync(join(tmpdir(), "su-unzip-"));
      writeFileSync(join(unpacked, "got.zip"), sent[0]!);
      execFileSync("/usr/bin/ditto", ["-x", "-k", join(unpacked, "got.zip"), join(unpacked, "out")]);
      const folder = join(unpacked, "out", "tests-1798000000000.xcresult");
      assert.equal(readFileSync(join(folder, "Data", "data.0~a b"), "utf8"), "result data");
      assert.equal(readlinkSync(join(folder, "Data", "outside")), "/etc/hosts", "a link goes as a link, never what it points at");
      assert.equal(existsSync(join(unpacked, "out", "__MACOSX")), false);
      // No zip is left behind.
      assert.deepEqual(execFileSync("/bin/ls", [tmpdir()], { encoding: "utf8" }).split("\n").filter((n) => n.startsWith("simulator-use-zip-")), []);

      // A folder over the limit is refused, and says so.
      setFolderLimit(4);
      const big = (await hosted("simulator-use/get", { id: `get_${"6".repeat(40)}`, file: id, url: "https://r2.example.test/put" })) as Record<string, unknown>;
      assert.equal(big.state, "failed");
      assert.match(String(big.error), /^folder_too_large/);
    } finally {
      setFolderLimit(2 * 1024 ** 3);
      globalThis.fetch = realFetch;
    }

    // The host's own folders, and the workspace's src, never become ids: their paths lose the host's folder.
    assert.equal(hostedText(`Cache: ${cache}`), "Cache: …");
    assert.equal(hostedText(`Workspace: ${workspace}/src.`), "Workspace: …/src.");
    // A folder that is a link to elsewhere is no download; one to a folder that holds a host folder is no id either.
    symlinkSync(home, join(cache, "home link"));
    assert.equal(hostedText(`See ${join(cache, "home link")}`), "See …/home link");
    symlinkSync(bin, join(cache, "bin link"));
    const linked = /file_[a-f0-9]{40}/.exec(hostedText(`See ${join(cache, "bin link")}`))?.[0];
    assert.ok(linked);
    await assert.rejects(hosted("simulator-use/get", { id: `get_${"7".repeat(40)}`, file: linked, url: "https://r2.example.test/put" }), /file_not_found/);
  });
});

test("a path is never read past the next one, nor a host folder linked however it is written, cut or escaped", { skip: process.platform !== "darwin" }, async () => {
  await onTheHost(async () => {
    const derived = join(cache, "DerivedData", "My Demo App-c83b5bc795dc");
    mkdirSync(join(derived, "Build", "Products"), { recursive: true });
    // A path not on disk ends where the next path in a host folder begins, whatever stands between them.
    for (const [text, want] of [
      [`DYLD_FRAMEWORK_PATH=${derived}/Build/Products/Release-iphonesimulator:${home}/Library/Frameworks`, "DYLD_FRAMEWORK_PATH=…/DerivedData/My Demo App-c83b5bc795dc/Build/Products/Release-iphonesimulator:~/Library/Frameworks"],
      [`${cache}/gone:${workspace}/src/x`, "…/gone:…/src/x"],
      [`[${cache}/gone][${state}/y]`, "[…/gone][…/y]"],
      [`${cache}/gone=${workspace}/x|${state}/y`, "…/gone=…/x|…/y"],
      [`The folder “${cache}/gone”→“${state}/x” failed`, "The folder “…/gone”→“…/x” failed"],
    ]) assert.equal(hostedText(text!), want);
    // The host's own folders, and the workspace's src, by any other spelling: no id, no name of theirs.
    for (const spelled of [`${cache}/`, `${cache}//`, `${cache}/.`, `${workspace}/`, `${workspace}//cache`, `${workspace}/./cache`, `${cache}/../src`, `${workspace}/src/`, `${state}/`]) {
      const out = hostedText(`See ${spelled} now`);
      noHostPath(out, spelled);
      assert.match(out, /^See …[/.a-z]* now$/, spelled);
    }
    // A line cut short inside a host folder's name (the tools cut long lines at 200 or 300 characters): none of it stays.
    for (const root of [workspace, cache, state]) {
      for (let k = 2; k < root.length; k++) assert.equal(hostedText(`Ld ${root.slice(0, k)}…`), "Ld …", root.slice(0, k));
    }
    const line = `ProcessInfoPlistFile ${derived}/Build/Products/My Demo App.app/Info.plist ${checkout}/My Demo App/Info.plist (in target 'My Demo App')`;
    for (let at = 30; at < line.length; at += 7) noHostPath(hostedText(`${line.slice(0, at)}…`), `cut at ${at}`);
    // An app's log of its own JSON, which escapes every slash.
    const json = JSON.stringify({ log: `${derived}/build.log`, home: `${home}/Documents` }).replaceAll("/", "\\/");
    const escaped = hostedText(json);
    assert.equal(escaped, '{"log":"…\\/DerivedData\\/My Demo App-c83b5bc795dc\\/build.log","home":"~\\/Documents"}');

    // Folders zip one at a time, and a folder by two spellings shares one zip.
    const folders = ["One.xcresult", "Two.xcresult"].map((name) => join(derived, "Results", name));
    for (const folder of folders) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "Info.plist"), "<plist/>");
    }
    const idOf = (path: string) => /file_[a-f0-9]{40}/.exec(hostedText(`Result bundle: ${hostPath(path)}`))![0];
    const ids = [idOf(folders[0]!), idOf(`${derived}/Results/../Results/One.xcresult`), idOf(folders[1]!)];
    assert.notEqual(ids[0], ids[1]);
    const zips = () => execFileSync("/bin/ls", [tmpdir()], { encoding: "utf8" }).split("\n").filter((n) => n.startsWith("simulator-use-zip-"));
    const realFetch = globalThis.fetch;
    const held: Array<() => void> = [];
    let most = 0;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      await new Response(init?.body).arrayBuffer();
      most = Math.max(most, zips().length);
      await new Promise<void>((resolve) => held.push(resolve));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    setAnswerWithin(200);
    try {
      const gets = ids.map((file, i) => hosted("simulator-use/get", { id: `get_${String(i + 1).repeat(40)}`, file, url: "https://r2.example.test/put" }) as Promise<Record<string, unknown>>);
      assert.deepEqual((await Promise.all(gets)).map((g) => g.state), ["running", "running", "running"]);
      // The first folder's zip is sent for both of its ids; the second's is not made until that zip is gone.
      assert.equal(held.length, 2);
      assert.equal(zips().length, 1);
      held.splice(0).forEach((release) => release());
      for (let i = 0; i < 100 && held.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(held.length, 1);
      held.splice(0).forEach((release) => release());
      for (const [i] of ids.entries()) {
        let got = (await hosted("simulator-use/get", { id: `get_${String(i + 1).repeat(40)}`, file: ids[i], url: "https://r2.example.test/put" })) as Record<string, unknown>;
        for (let n = 0; n < 50 && got.state === "running"; n++) got = (await hosted("simulator-use/get", { id: `get_${String(i + 1).repeat(40)}`, file: ids[i], url: "https://r2.example.test/put" })) as Record<string, unknown>;
        assert.equal(got.state, "done", JSON.stringify(got));
      }
      assert.equal(most, 1);
      assert.deepEqual(zips(), []);
    } finally {
      setAnswerWithin(8_000);
      globalThis.fetch = realFetch;
    }
  });
});

test("an operation's error for the host names no path of it either, and makes no id", { skip: process.platform !== "darwin" }, async () => {
  await onTheHost(async () => {
    // A synced project whose folder is a file: the sync's own error quotes the path.
    const project = `prj_${"d".repeat(32)}`;
    writeFileSync(join(workspace, "src", project), "not a folder");
    const id = `sync_${"e".repeat(40)}`;
    await hosted("simulator-use/sync", { op: "manifest", id, project, page: 0, pages: 1, entries: [] });
    const placed = (await hosted("simulator-use/sync", { op: "place", id })) as Record<string, unknown>;
    assert.equal(placed.state, "failed");
    noHostPath(String(placed.error), "place");
    assert.match(String(placed.error), /^E\w+: .*'\.'$/);
    assert.equal(hostedText(`kept at ${join(state, "crash-reports")}`, false), "kept at …/crash-reports");
  });
});

test("a path as NoMac's API answers it is the workspace's, only where a tool takes a path in it", { skip: process.platform !== "darwin" }, async () => {
  await onTheHost(async () => {
    const src = join(workspace, "src");
    const upload = `upload_${"c".repeat(32)}`;
    assert.deepEqual(hostedArgs("app_run", { path: handle, scheme: "My Demo App" }), { path: checkout, scheme: "My Demo App" });
    assert.deepEqual(hostedArgs("tests_run", { path: `${handle}/My Demo App` }), { path: join(checkout, "My Demo App") });
    assert.deepEqual(hostedArgs("app_control", { action: "install", app: `${upload}/Demo.app` }), { action: "install", app: join(src, upload, "Demo.app") });
    assert.deepEqual(hostedArgs("app_control", { action: "storekit", value: `${handle}/My Demo App/Products.storekit` }), { action: "storekit", value: join(checkout, "My Demo App", "Products.storekit") });
    // Anything else stays as it was sent: an absolute path, a folder by another name, a bundle id, typed text.
    for (const [tool, args] of [["app_run", { path: checkout }], ["app_run", { path: "My Demo App" }], ["app_logs", { app: handle }], ["ui_act", { text: handle }], ["app_control", { action: "launch", app: "com.example.mydemo" }]] as const) {
      assert.deepEqual(hostedArgs(tool, args), args, `${tool} ${JSON.stringify(args)}`);
    }
  });
});

test("names: a download keeps what NoMac reads after an id, and a repository is its link's last part", () => {
  assert.equal(downloadName("build-1798000000000.log", "file"), "build-1798000000000.log");
  assert.equal(downloadName("tests-1798000000000.xcresult", "folder"), "tests-1798000000000.xcresult.zip");
  assert.equal(downloadName("My Démo App-2026-12-23.ips", "file"), "My_D_mo_App-2026-12-23.ips");
  assert.equal(downloadName("trailing.", "file"), "trailing");
  assert.equal(downloadName("…", "file"), "_");
  const long = downloadName(`${"x".repeat(200)}.xcresult`, "folder");
  assert.equal(long.length, 120);
  assert.match(long, /^x+\.xcresult\.zip$/);
  assert.equal(repositoryName("https://github.com/example/my-demo-app.git"), "my-demo-app");
  assert.equal(repositoryName("https://gitlab.com/group/sub/app"), "app");
  assert.equal(repositoryName("https://example.com/a%20b"), undefined);
});
