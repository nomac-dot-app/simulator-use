import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { parseArgs } from "../src/cli.ts";
import { appInfo, appPids, freshFile, install, pasteHelper, plistValue, sendPush, setPasteboard, ownLines } from "../src/engine/apps.ts";
import { isOurs } from "../src/engine/exec.ts";
import { cleanConsole, crashReports, parseSystemLog, summarizeIps } from "../src/engine/logs.ts";
import { appControl, openUrl, pushJson } from "../src/tools/app-control.ts";
import { parseSince } from "../src/tools/app-logs.ts";
import { ToolError } from "../src/errors.ts";

// Lines as `log show --style compact` printed them for the sample app on iOS 26.5.
const LOG = `Timestamp               Ty Process[PID:TID]
2026-10-19 01:56:17.408 Df Demo[94957:88904] (libMobileGestalt.dylib) No persisted cache on this platform.
2026-10-19 01:56:17.418 A  Demo[94957:88912] (RunningBoardServices) didChangeInheritances
2026-10-19 01:56:21.399 E  Demo[94957:88904] [com.apple.UIKit:UIKBFeedbackGenerator] Error creating CHHapticPattern
2026-10-19 01:56:22.114 E  Demo[94957:88904] [dev.simtap.demo:login] sign-in rejected: invalid email or password
2026-10-19 01:57:23.051 I  Demo[94957:88904] [dev.simtap.demo:login] signed in
2026-10-19 01:57:24.000 Df Demo[94957:88904] (Demo) plain NSLog line`;

test("system log lines read short: time, level, the app's own category, the message", () => {
  const lines = parseSystemLog(LOG, "dev.simtap.demo");
  assert.deepEqual(
    lines.map((l) => `${l.time} ${l.level}|${l.text}`),
    [
      "01:56:17.408 |(libMobileGestalt.dylib): No persisted cache on this platform.",
      "01:56:21.399 error|com.apple.UIKit:UIKBFeedbackGenerator: Error creating CHHapticPattern",
      "01:56:22.114 error|login: sign-in rejected: invalid email or password",
      "01:57:23.051 info|login: signed in",
      "01:57:24.000 |(Demo): plain NSLog line",
    ],
  );
  // Activity lines (type A) are never kept.
  assert.ok(!lines.some((l) => l.text.includes("didChangeInheritances")));
});

// As `log show` printed an app named "Tést Δ" (iOS 27.2, December 19, 2026).
test("an app whose name has spaces keeps its system log lines", () => {
  const lines = parseSystemLog("2026-12-19 12:32:06.908 Df Tést Δ[4762:51bc] [com.example.test.unitest:start] own log line\n2026-12-19 12:32:07.000 E  My Demo App[12:a] (My Demo App) read [4:2] of it", "com.example.test.unitest");
  assert.deepEqual(lines.map((l) => `${l.level}|${l.text}`), ["|start: own log line", "error|(My Demo App): read [4:2] of it"]);
});

test("print output loses the Simulator's start-up noise and carriage returns", () => {
  const text = "objc[94461]: Class UIAccessibilityLoaderWebShared is implemented in both /a and /b. One of the duplicates must be removed or renamed.\r\nSign In tapped, ok: false\r\n\r\nDemo/App.swift:64: Fatal error: Demo crash\r\n";
  assert.deepEqual(cleanConsole(text), ["Sign In tapped, ok: false", "Demo/App.swift:64: Fatal error: Demo crash"]);
});

test("a crash report becomes the exception, the reason and the frames down to the app's own", () => {
  const ips = readFileSync(new URL("fixtures/crash-fatal-error.ips", import.meta.url), "utf8");
  const summary = summarizeIps(ips, "Demo");
  assert.equal(summary[0], "exception: EXC_BREAKPOINT SIGTRAP");
  assert.equal(summary[1], "reason: Trace/BPT trap: 5");
  assert.equal(summary[2], "crashed thread:");
  assert.equal(summary[3], "  libswiftCore.dylib _assertionFailure(_:_:file:line:flags:)");
  assert.match(summary[4]!, /^ {2}Demo\.debug\.dylib closure .* in ItemsView\.body\.getter \(App\.swift:64\)$/);
  // Two frames past the app's last one, then the framework's internals are left out.
  assert.equal(summary.length, 7);
  assert.deepEqual(summarizeIps("{}\nnot json"), ["(unreadable crash report)"]);
});

test("since takes 30s, 5m, 1h or seconds, capped at an hour", () => {
  assert.equal(parseSince(undefined), 300);
  assert.equal(parseSince("30s"), 30);
  assert.equal(parseSince("5m"), 300);
  assert.equal(parseSince("2h"), 3600);
  assert.equal(parseSince("90"), 90);
  assert.match(String(parseSince("yesterday")), /like 30s, 5m or 1h/);
});

test("a push from plain text, or the agent's JSON checked the way simctl will", () => {
  assert.deepEqual(JSON.parse(pushJson("Your order shipped")), { aps: { alert: "Your order shipped", sound: "default" } });
  assert.equal(pushJson('{"aps":{"alert":"Hi"},"orderId":7}'), '{"aps":{"alert":"Hi"},"orderId":7}');
  assert.throws(() => pushJson('{"alert":"Hi"}'), (e: unknown) => e instanceof ToolError && /needs an "aps" object/.test(e.message));
  assert.throws(() => pushJson("{nope"), (e: unknown) => e instanceof ToolError && /not valid JSON/.test(e.message));
  assert.throws(() => pushJson(JSON.stringify({ aps: { alert: "x".repeat(5000) } })), /over 4 KB/);
});

test("a push iOS refuses (UNErrorDomain 2003) says whether the app is missing or has no notification permission", async () => {
  const bin = mkdtempSync(join(tmpdir(), "su-push-"));
  const record = join(bin, "calls");
  // A stand-in xcrun: simctl push refuses as iOS 27.2 does; get_app_container answers by INSTALLED; anything else fails.
  writeFileSync(join(bin, "xcrun"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${record}"\ncase "$2" in\n  push) cat > /dev/null; echo "An error was encountered processing the command (domain=UNErrorDomain, code=2003):" >&2; exit 1 ;;\n  get_app_container) [ "$INSTALLED" = 1 ] && echo /path && exit 0; exit 2 ;;\nesac\nexit 1\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, INSTALLED: process.env.INSTALLED };
  process.env.PATH = `${bin}:${saved.PATH}`;
  try {
    process.env.INSTALLED = "1";
    await assert.rejects(sendPush("UDID", "dev.example.app", pushJson("Hi")), (error: ToolError) => {
      assert.match(error.message, /^iOS refused the push: dev\.example\.app has no notification permission/);
      assert.match(error.next ?? "", /requestAuthorization/);
      return true;
    });
    process.env.INSTALLED = "0";
    await assert.rejects(sendPush("UDID", "dev.example.app", pushJson("Hi")), (error: ToolError) => error.message === "dev.example.app is not installed on this Simulator, so iOS refused the push." && /app_run/.test(error.next ?? ""));
    assert.match(readFileSync(record, "utf8"), /simctl push UDID dev\.example\.app -\nsimctl get_app_container UDID dev\.example\.app/);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.INSTALLED === undefined) delete process.env.INSTALLED; else process.env.INSTALLED = saved.INSTALLED;
  }
});

test("simctl appinfo's plist reads by key", () => {
  const info = 'CFBundleDisplayName = Demo;\n    CFBundleExecutable = Demo;\n    CFBundleIdentifier = "dev.simtap.demo";';
  assert.equal(plistValue(info, "CFBundleExecutable"), "Demo");
  assert.equal(plistValue(info, "CFBundleIdentifier"), "dev.simtap.demo");
  assert.equal(plistValue(info, "CFBundleVersion"), undefined);
});

// As simctl 27.2 printed Home Assistant's app, "Home Assistant Δ.app" (December 19, 2026): every letter outside ASCII escaped,
// in the path too. The path kept its escape, so the app's own name was not read and the app never counted as in front.
test("an app whose .app has a letter outside ASCII in its name is known by its name as written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "simuse-appinfo-")), bin = join(dir, "bin"), app = join(dir, "Home Assistant Δ 🏠.app"), path = process.env.PATH;
  mkdirSync(bin); mkdirSync(app);
  const escaped = app.replace(/[^\x00-\x7f]/g, (unit) => `\\U${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);
  assert.match(escaped, /Home Assistant \\U0394 \\Ud83c\\Udfe0\.app$/);
  writeFileSync(join(dir, "answer"), `{\n    CFBundleDisplayName = "Home Assistant \\U0394";\n    CFBundleExecutable = "Home Assistant \\U0394";\n    CFBundleIdentifier = "io.example.home";\n    Path = "${escaped}";\n}\n`);
  writeFileSync(join(bin, "xcrun"), `#!/bin/sh\ncat "${join(dir, "answer")}"\n`, { mode: 0o755 });
  writeFileSync(join(dir, "executable"), "Cafe\u0301 Δ\n");
  // plutil's answer for the plist of that very folder, and a failure for any other path.
  writeFileSync(join(bin, "plutil"), `#!/bin/sh\n[ -d "$(dirname "$4")" ] || exit 1\ncase "$2" in CFBundleDisplayName) echo "Home Assistant Δ";; CFBundleExecutable) cat "${join(dir, "executable")}";; *) exit 1;; esac\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.deepEqual(await appInfo("UDID", "io.example.home"), { executable: "Caf\u00e9 Δ", name: "Home Assistant Δ" });
    // With no plist to read, simctl's own words are taken back to the name as written.
    assert.equal(plistValue('CFBundleName = "Caf\\U00e9";', "CFBundleName"), "Café");
  } finally {
    process.env.PATH = path;
  }
});

test("an app is known by its name in each of its languages", { skip: process.platform !== "darwin" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "simuse-names-")), bin = join(dir, "bin"), app = join(dir, "Local.app"), path = process.env.PATH;
  for (const folder of [bin, app, join(app, "en.lproj"), join(app, "fr.lproj"), join(app, "de.lproj")]) mkdirSync(folder);
  writeFileSync(join(app, "Info.plist"), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleDisplayName</key><string>Local</string><key>CFBundleExecutable</key><string>Local</string></dict></plist>');
  writeFileSync(join(app, "en.lproj/InfoPlist.strings"), '"CFBundleDisplayName" = "Nearby";\n');
  writeFileSync(join(app, "fr.lproj/InfoPlist.strings"), '"CFBundleName" = "Près d\u2019ici";\n');
  writeFileSync(join(app, "de.lproj/InfoPlist.strings"), '"NSCameraUsageDescription" = "Kamera";\n');
  writeFileSync(join(bin, "xcrun"), `#!/bin/sh\ncat <<'X'\n{\n    CFBundleDisplayName = Nearby;\n    CFBundleIdentifier = "io.example.local";\n    Path = "${app}";\n}\nX\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.deepEqual(await appInfo("UDID", "io.example.local"), { executable: "Local", name: "Local", names: ["Nearby", "Près d\u2019ici"] });
    // An app with one name has none beside it.
    for (const lang of ["en", "fr"]) rmSync(join(app, `${lang}.lproj`), { recursive: true });
    assert.deepEqual(await appInfo("UDID", "io.example.local"), { executable: "Local", name: "Local" });
  } finally {
    process.env.PATH = path;
  }
});

test("an app's process is found whichever way its accented name is written in its path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "simuse-pgrep-")), path = process.env.PATH;
  writeFileSync(join(dir, "pgrep"), `#!/bin/sh\nprintf '%s' "$4" > "${join(dir, "pattern")}"\necho 42\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${path}`;
  try {
    assert.deepEqual(await appPids("UDID", "Caf\u00e9 (test)"), [42]);
  } finally {
    process.env.PATH = path;
  }
  const pattern = new RegExp(readFileSync(join(dir, "pattern"), "utf8"));
  for (const name of ["Caf\u00e9 (test)", "Cafe\u0301 (test)"]) assert.match(`/x/Devices/UDID/data/Application/A1/${name}.app/${name} -arg`, pattern);
  assert.doesNotMatch("/x/Devices/UDID/data/Application/A1/Cafe (test).app/Cafe (test)", pattern);
});

test("the CLI reads app_control the way people type it", () => {
  assert.deepEqual(parseArgs(appControl, ["launch", "dev.example.app"]), { action: "launch", value: "dev.example.app" });
  assert.deepEqual(parseArgs(appControl, ["grant", "photos", "--app", "dev.example.app"]), { action: "grant", value: "photos", app: "dev.example.app" });
  assert.deepEqual(parseArgs(appControl, ["location", "47.4979,19.0402"]), { action: "location", value: "47.4979,19.0402" });
  assert.match(String(parseArgs(appControl, ["push", "hi", "extra"])), /Unexpected "extra"/);
});

test("a relaunch's console file holds only the new launch's lines, while the old launcher still writes", () => {
  // October 23: the old launcher kept writing at its offset into the truncated file, leaving NUL bytes.
  const file = join(mkdtempSync(join(tmpdir(), "su-console-")), "dev.example.app.console.log");
  const old = openSync(file, "w");
  writeSync(old, "the first launch printed this line\n");
  const fresh = freshFile(file);
  writeSync(fresh, "second launch\n");
  writeSync(old, "the first launch ending\n");
  closeSync(old);
  closeSync(fresh);
  const text = readFileSync(file, "utf8");
  assert.equal(text, "second launch\n");
  assert.equal(text.includes("\0"), false);
});

test("an install refused for an app that needs a later iOS says which, and how to fix it", { skip: process.platform !== "darwin" }, async () => {
  const app = join(mkdtempSync(join(tmpdir(), "su-min-os-")), "Demo.app");
  mkdirSync(app);
  writeFileSync(join(app, "Info.plist"), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.demo</string><key>MinimumOSVersion</key><string>27.1</string></dict></plist>\n');
  // No such Simulator, so simctl refuses at once and none is touched.
  const none = "00000000-0000-0000-0000-000000000000";
  await assert.rejects(install(none, app, "iOS 27.0"), (error: ToolError) => {
    assert.equal(error.message, `Could not install ${app}: it needs iOS 27.1 (its deployment target) and this Simulator runs iOS 27.0.`);
    assert.equal(error.next, "Build it with a deployment target of iOS 27.0 or earlier (IPHONEOS_DEPLOYMENT_TARGET), then install it again.");
    return true;
  });
  // A phone on that iOS or later, or no runtime known: the refusal as simctl gave it.
  for (const runtime of ["iOS 27.1", undefined]) {
    await assert.rejects(install(none, app, runtime), (error: ToolError) => /^Could not install .*: xcrun simctl: /.test(error.message) && /iphonesimulator/.test(error.next ?? ""));
  }
});

test("crash reports are the app's own on this Simulator: another app named the same, or another device, is left out", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "su-crashes-"));
  const here = "B618F794-4904-462A-B413-DCB46824A2DE", other = "0D0C2E7A-1111-4222-8333-944455556666";
  const report = (bundle: string, udid: string, symbol: string) =>
    `${JSON.stringify({ app_name: "Demo", bundleID: bundle, bug_type: "309" })}\n${JSON.stringify({
      captureTime: "2026-10-25 10:00:00.0000 +0000", procPath: `/Users/me/Library/Developer/CoreSimulator/Devices/${udid}/data/Containers/Bundle/Application/X/Demo.app/Demo`,
      coalitionName: `com.apple.CoreSimulator.SimDevice.${udid}`, exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" }, faultingThread: 0,
      threads: [{ triggered: true, frames: [{ imageIndex: 0, symbol }] }], usedImages: [{ name: "Demo" }] })}`;
  writeFileSync(join(dir, "Demo-2026-10-25-100001.ips"), report("dev.simtap.demo", here, "mine"));
  writeFileSync(join(dir, "Demo-2026-10-25-100002.ips"), report("dev.deviceloop.demo", here, "another app's"));
  writeFileSync(join(dir, "Demo-2026-10-25-100003.ips"), report("dev.simtap.demo", other, "another device's"));
  const crashes = await crashReports("Demo", 0, { bundleId: "dev.simtap.demo", udid: here, dir });
  assert.deepEqual(crashes.map((c) => c.file), [join(dir, "Demo-2026-10-25-100001.ips")]);
  assert.ok(crashes[0]!.summary.some((l) => l.includes("mine")));
});

test("pasted text reaches the Simulator on standard input, never in an argument, through the phone's own helper too", async () => {
  const bin = mkdtempSync(join(tmpdir(), "su-xcrun-"));
  const record = join(bin, "calls");
  // A stand-in xcrun: each call's arguments, then what came on its input; pbcopy fails as it does for a user with no
  // screen session (a shared host's), so the phone's own helper is used.
  writeFileSync(join(bin, "xcrun"), `#!/bin/sh\nprintf 'args:%s\\n' "$*" >> "${record}"\nprintf 'input:' >> "${record}"\ncat >> "${record}"\nprintf '\\n' >> "${record}"\n[ "$2" = pbcopy ] && exit 1\nexit 0\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const text = "hunter2 é 日本";
    if (pasteHelper()) {
      await setPasteboard("UDID", text);
      const calls = readFileSync(record, "utf8");
      assert.match(calls, /args:simctl pbcopy UDID\ninput:hunter2 é 日本/);
      assert.match(calls, /args:simctl spawn UDID \S+simulator-use-pbset -\ninput:hunter2 é 日本/);
      assert.doesNotMatch(calls.split("\n").filter((l) => l.startsWith("args:")).join("\n"), /hunter2/);
    } else {
      await assert.rejects(setPasteboard("UDID", text), /clipboard/);
      assert.doesNotMatch(readFileSync(record, "utf8").split("\n").filter((l) => l.startsWith("args:")).join("\n"), /hunter2/);
    }
  } finally {
    process.env.PATH = path;
  }
});

test("pasted text set by simctl is read back, and set from inside the phone when it did not arrive (Device Hub open)", async () => {
  for (const hubOpen of [false, true]) {
    const bin = mkdtempSync(join(tmpdir(), "su-pb-"));
    const record = join(bin, "calls");
    const board = join(bin, "board");
    // A stand-in xcrun with a clipboard: pbcopy keeps its input, pbpaste prints it; with Device Hub open, pbcopy's
    // input is lost (the Mac's empty clipboard wins) and only the helper inside the phone sets it.
    const pbcopy = hubOpen ? "cat > /dev/null; : > \"$B\"" : "cat > \"$B\"";
    writeFileSync(join(bin, "xcrun"), `#!/bin/sh\nB="${board}"\nprintf 'args:%s\\n' "$*" >> "${record}"\ncase "$2" in\n  pbcopy) ${pbcopy} ;;\n  pbpaste) cat "$B" 2>/dev/null ;;\n  spawn) cat > "$B" ;;\nesac\nexit 0\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      if (hubOpen && !pasteHelper()) {
        // A build without the helper (SIMULATOR_USE_SKIP_NATIVE) says why instead of pasting the wrong text.
        await assert.rejects(setPasteboard("UDID", "hunter2 é 日本 🚀"), /clipboard: simctl pbcopy's text did not reach the phone/);
        continue;
      }
      await setPasteboard("UDID", "hunter2 é 日本 🚀");
      assert.equal(readFileSync(board, "utf8"), "hunter2 é 日本 🚀");
      const calls = readFileSync(record, "utf8").trim().split("\n");
      assert.deepEqual(calls.map((l) => l.split(" ").slice(0, 2).join(" ")), hubOpen ? ["args:simctl pbcopy", "args:simctl pbpaste", "args:simctl spawn"] : ["args:simctl pbcopy", "args:simctl pbpaste"]);
      assert.doesNotMatch(calls.join("\n"), /hunter2/);
    } finally {
      process.env.PATH = path;
    }
  }
});

test("the clipboard read back must be exact, and a pbpaste that fails trusts pbcopy when the phone has no helper", async () => {
  for (const kind of ["newline", "fails"] as const) {
    const bin = mkdtempSync(join(tmpdir(), "su-pb2-"));
    const record = join(bin, "calls");
    const board = join(bin, "board");
    // pbcopy keeps its input; pbpaste adds a newline (not the text, exactly) or fails.
    const pbpaste = kind === "newline" ? 'cat "$B"; printf "\\n"' : "exit 1";
    writeFileSync(join(bin, "xcrun"), `#!/bin/sh\nB="${board}"\nprintf 'args:%s\\n' "$*" >> "${record}"\ncase "$2" in\n  pbcopy) cat > "$B" ;;\n  pbpaste) ${pbpaste} ;;\n  spawn) cat > "$B.helper" ;;\nesac\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const helper = Boolean(pasteHelper());
      if (kind === "newline" && !helper) {
        await assert.rejects(setPasteboard("UDID", "abc"), /did not reach the phone/);
        continue;
      }
      await setPasteboard("UDID", "abc");
      const verbs = readFileSync(record, "utf8").trim().split("\n").map((l) => l.split(" ")[1]);
      // An inexact read back, or none with a helper there, sets it from inside the phone; none without one trusts pbcopy.
      assert.deepEqual(verbs, helper ? ["pbcopy", "pbpaste", "spawn"] : ["pbcopy", "pbpaste"]);
    } finally {
      process.env.PATH = path;
    }
  }
});

test("a link opens through the engine's input; a shared host never puts it in simctl's arguments", async () => {
  const bin = mkdtempSync(join(tmpdir(), "su-open-"));
  const record = join(bin, "calls");
  writeFileSync(join(bin, "xcrun"), `#!/bin/sh\nprintf 'args:%s\\n' "$*" >> "${record}"\nexit 0\n`, { mode: 0o755 });
  // A stand-in engine: ready, then it answers each request and keeps what it was asked.
  writeFileSync(join(bin, "engine"), `#!/bin/sh\necho '{"ready":true}'\nwhile read -r line; do printf 'engine:%s\\n' "$line" >> "${record}"; echo '{"ok":true}'; done\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, ENGINE: process.env.SIMULATOR_USE_ENGINE, HOSTED: process.env.SIMULATOR_USE_HOSTED };
  process.env.PATH = `${bin}:${saved.PATH}`;
  const link = "myapp://sign-in?token=hunter2";
  try {
    process.env.SIMULATOR_USE_ENGINE = join(bin, "engine");
    await openUrl("UDID-OPEN-1", link);
    assert.match(readFileSync(record, "utf8"), /engine:\{"op":"open_url","url":"myapp:\/\/sign-in\?token=hunter2"\}/);
    process.env.SIMULATOR_USE_ENGINE = "off";
    process.env.SIMULATOR_USE_HOSTED = "1";
    await assert.rejects(openUrl("UDID-OPEN-2", link), /Could not open the link/);
    assert.doesNotMatch(readFileSync(record, "utf8"), /args:/, "no simctl call on a shared host");
    delete process.env.SIMULATOR_USE_HOSTED;
    await openUrl("UDID-OPEN-3", link);
    assert.match(readFileSync(record, "utf8"), /args:simctl openurl UDID-OPEN-3/, "a machine of one user without the engine still opens it");
  } finally {
    process.env.PATH = saved.PATH;
    for (const [key, value] of [["SIMULATOR_USE_ENGINE", saved.ENGINE], ["SIMULATOR_USE_HOSTED", saved.HOSTED]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the system log is asked for an accented app's lines in both spellings: Xcode writes the product's name decomposed, and the log compares letter for letter", () => {
  const composed = "Tést Δ".normalize("NFC"), decomposed = "Tést Δ".normalize("NFD");
  for (const name of [composed, decomposed]) {
    assert.equal(ownLines(name, "test.nomac.accent"), `(process == "${composed}" OR process == "${decomposed}") AND ((sender == "${composed}" OR sender == "${decomposed}") OR subsystem BEGINSWITH "test.nomac.accent")`);
  }
  assert.equal(ownLines("My Test App", "test.nomac.spaces"), 'process == "My Test App" AND (sender == "My Test App" OR subsystem BEGINSWITH "test.nomac.spaces")');
});

test("an accented app's log stream is known as ours without a UTF-8 locale too, so a launch keeps it", { skip: process.platform !== "darwin" && "macOS's ps" }, async () => {
  const kept = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE };
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", "simctl", "spawn", "log stream", ownLines("Tést Δ", "test.nomac.accent")], { stdio: "ignore" });
  try {
    for (const locale of ["C", "en_US.UTF-8", undefined]) {
      for (const name of Object.keys(kept)) delete process.env[name];
      if (locale) process.env.LC_ALL = locale;
      assert.equal(await isOurs(child.pid!, /log stream .*process == "Tést Δ"/), true, `locale ${locale ?? "none"}`);
      assert.equal(await isOurs(child.pid!, /log stream .*process == "Test"/), false);
    }
  } finally {
    child.kill();
    for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});
