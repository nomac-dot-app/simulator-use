// Widgets on a phone when its agent asks (device_use widgets "on", LIM-417): chronod enabled and started where a NoMac
// phone boots without it, Apple's own widget extensions ended once they have loaded, and nothing at all for a call that
// does not ask. xcrun and ps are scripts on PATH that log their arguments; plutil reads real Info.plists.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { listDevices } from "../src/engine/simctl.ts";
import { appexOf, appleWidgets, elapsed, endAppleWidgets, keeping, parseProcesses, resetWidgets, serviceState, SETTLE_S, stopKeeping, widgetsOn } from "../src/engine/widgets.ts";
import { deviceUse } from "../src/tools/device-use.ts";
import { restoreEnv } from "./env.ts";

const mac = { skip: process.platform !== "darwin" };
const UDID = "5E55E550-0000-4000-8000-000000000002";
const OTHER = "5E55E553-0000-4000-8000-000000000003";

// As launchctl prints a NoMac phone's overrides on iOS 27.2 (launchd_sim).
const OFF = 'disabled services = {\n\t"com.apple.PosterBoard" => disabled\n\t"com.apple.chronod" => disabled\n\t"com.apple.navd" => disabled\n}\n';
const ON = 'disabled services = {\n\t"com.apple.PosterBoard" => disabled\n\t"com.apple.chronod" => enabled\n}\n';
const STOCK = 'disabled services = {\n\t"com.apple.CSCSupportd" => disabled\n}\n';

const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${body}</dict></plist>\n`;
const nsExtension = (point: string) => `<key>NSExtension</key><dict><key>NSExtensionPointIdentifier</key><string>${point}</string></dict>`;
const exExtension = (point: string) => `<key>EXAppExtensionAttributes</key><dict><key>EXExtensionPointIdentifier</key><string>${point}</string></dict>`;

/**
 * A phone as a host has it: a runtime with Apple's extensions (paths with spaces, as "iOS 27.2.simruntime"), the phone's
 * data with an app's own widget extension, xcrun answering launchctl and getenv, and ps listing the phone's processes.
 */
function phone(disabled: string) {
  const dir = mkdtempSync(join(tmpdir(), "su-widgets-"));
  const root = join(dir, "Runtimes/iOS 27.2.simruntime/Contents/Resources/RuntimeRoot");
  const appex = (path: string, body: string) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, "Info.plist"), plist(body));
    return join(root, path);
  };
  const calendar = appex("Applications/MobileCal.app/PlugIns/CalendarWidgetExtension.appex", nsExtension("com.apple.widgetkit-extension"));
  const controls = appex("System/Library/ExtensionKit/Extensions/Messages Storage Controls.appex", exExtension("com.apple.widgetkit-extension"));
  const share = appex("Applications/Health.app/PlugIns/HealthShare.appex", nsExtension("com.apple.share-services"));
  const intents = appex("Applications/News.app/PlugIns/NewsTodayIntents.appex", nsExtension("com.apple.intents-service"));
  const own = join(dir, `Devices/${UDID}/data/Containers/Bundle/Application/X/Demo.app/PlugIns/DemoWidgets.appex`);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "Info.plist"), plist(nsExtension("com.apple.widgetkit-extension")));
  writeFileSync(join(dir, "disabled"), disabled);
  // pid ppid etime command: this phone's launchd_sim (100), another phone's (200) and their children.
  writeFileSync(join(dir, "ps.txt"), [
    ` 100     1    04:00:03 launchd_sim ${dir}/Devices/${UDID}/data/var/run/launchd_bootstrap.plist`,
    ` 200     1    04:00:03 launchd_sim ${dir}/Devices/${OTHER}/data/var/run/launchd_bootstrap.plist`,
    ` 101   100       01:02 ${calendar}/CalendarWidgetExtension -BSServiceDomains {"XPCService":{}} -LaunchArguments e30=`,
    ` 102   100    1-00:00:05 ${controls}/Messages Storage Controls -AppleLanguages ("en-US")`,
    ` 103   100       00:05 ${calendar}/CalendarWidgetExtension -BSServiceDomains {}`,
    ` 104   100       09:00 ${share}/HealthShare -BSServiceDomains {}`,
    ` 105   100       09:00 ${own}/DemoWidgets -BSServiceDomains {}`,
    ` 106   100       09:00 ${root}/System/Library/CoreServices/SpringBoard.app/SpringBoard`,
    ` 107   100       02:00 ${intents}/NewsTodayIntents -BSServiceDomains {}`,
    ` 201   200       09:00 ${calendar}/CalendarWidgetExtension -BSServiceDomains {}`,
    "",
  ].join("\n"));
  writeFileSync(join(dir, "xcrun"), `#!/bin/sh
printf '%s\\n' "$*" >> "${dir}/calls"
case "$*" in
  *"launchctl print-disabled system") cat "${dir}/disabled" ;;
  *"getenv "*" SIMULATOR_ROOT") echo "${root}" ;;
  "simctl list devices --json") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-27-2":[{"udid":"${UDID}","name":"iPhone 17 Pro","state":"Booted","isAvailable":true,"deviceTypeIdentifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro"}]}}' ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(dir, "ps"), `#!/bin/sh\nprintf '%s\\n' "ps $*" >> "${dir}/calls"\ncat "${dir}/ps.txt"\n`, { mode: 0o755 });
  const calls = () => {
    try {
      return readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { dir, root, calls };
}

async function on<T>(dir: string, hosted: boolean, body: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  process.env.PATH = `${dir}:${process.env.PATH}`;
  process.env.SIMULATOR_USE_STATE_DIR = join(dir, "state");
  if (hosted) process.env.SIMULATOR_USE_HOSTED = "1";
  else delete process.env.SIMULATOR_USE_HOSTED;
  try {
    return await body();
  } finally {
    // A keeper's look started by the body may still be on its way: once its commands stop coming, it has ended, so
    // none of it runs under the next test's PATH.
    resetWidgets();
    await quiet(dir);
    restoreEnv(saved);
  }
}

/** Waits until the phone's commands have stopped for 300 ms (at most 5 s). */
async function quiet(dir: string): Promise<void> {
  const count = () => {
    try {
      return readFileSync(join(dir, "calls"), "utf8").length;
    } catch {
      return 0;
    }
  };
  let last = count();
  for (let still = 0, waited = 0; still < 3 && waited < 5000; waited += 100) {
    await new Promise((done) => setTimeout(done, 100));
    const now = count();
    still = now === last ? still + 1 : 0;
    last = now;
  }
}

test("launchctl's overrides, ps's elapsed times and lines, and an extension's folder are read as a host prints them", () => {
  assert.equal(serviceState(OFF, "com.apple.chronod"), "disabled");
  assert.equal(serviceState(ON, "com.apple.chronod"), "enabled");
  assert.equal(serviceState(STOCK, "com.apple.chronod"), undefined);
  assert.equal(serviceState('\t"com.apple.chronod" => true\n', "com.apple.chronod"), "disabled");
  assert.equal(serviceState('\t"com.apple.chronodx" => disabled\n', "com.apple.chronod"), undefined);
  assert.equal(elapsed("00:05"), 5);
  assert.equal(elapsed("01:02:03"), 3723);
  assert.equal(elapsed("2-01:00:00"), 176_400);
  assert.deepEqual(parseProcesses(" 101   100       01:02 /R R/X.appex/X -a b\njunk\n"), [{ pid: 101, ppid: 100, seconds: 62, command: "/R R/X.appex/X -a b" }]);
  assert.equal(appexOf("/a/iOS 27.2.simruntime/R/Messages Storage Controls.appex/Messages Storage Controls -x"), "/a/iOS 27.2.simruntime/R/Messages Storage Controls.appex");
  assert.equal(appexOf("/a/SpringBoard.app/SpringBoard"), undefined);
});

test("Apple's widget and widget-intents extensions are this phone's children run from the runtime; an app's own never, nor Apple's other extensions", mac, async () => {
  const { dir, root } = phone(OFF);
  const procs = parseProcesses(readFileSync(join(dir, "ps.txt"), "utf8"));
  assert.deepEqual((await appleWidgets(procs, UDID, root)).map((p) => p.pid), [101, 102, 103, 107]);
  assert.deepEqual((await appleWidgets(procs, OTHER, root)).map((p) => p.pid), [201]);
  assert.deepEqual(await appleWidgets(procs, "5E55E550-0000-4000-8000-00000000FFFF", root), [], "a phone with no launchd_sim here has none");
  rmSync(dir, { recursive: true, force: true });
});

test("only the ones that have run SETTLE_S seconds are ended, so that each loads first", mac, async () => {
  const { dir } = phone(OFF);
  assert.ok(SETTLE_S > 5 && SETTLE_S <= 62);
  const ended: number[] = [];
  await on(dir, true, async () => assert.equal(await endAppleWidgets(UDID, (pid) => ended.push(pid)), 3));
  assert.deepEqual(ended, [101, 102, 107]);
  rmSync(dir, { recursive: true, force: true });
});

test("on a NoMac phone, widgets on enables and starts chronod once and looks after Apple's widgets; asked again, nothing more", mac, async () => {
  const { dir, root, calls } = phone(OFF);
  await on(dir, true, async () => {
    assert.deepEqual(await widgetsOn(UDID), { already: false });
    const asked = calls().filter((c) => !c.startsWith("ps "));
    assert.deepEqual(asked, [
      `simctl spawn ${UDID} launchctl print-disabled system`,
      `simctl spawn ${UDID} launchctl enable system/com.apple.chronod`,
      `simctl getenv ${UDID} SIMULATOR_ROOT`,
      `simctl spawn ${UDID} launchctl bootstrap system ${root}/System/Library/LaunchDaemons/com.apple.chronod.plist`,
      `simctl spawn ${UDID} launchctl kickstart system/com.apple.chronod`,
    ]);
    assert.equal(keeping(UDID), true);
    // launchd now lists it enabled: a second call (or one after this server restarted) changes nothing.
    writeFileSync(join(dir, "disabled"), ON);
    stopKeeping();
    assert.deepEqual(await widgetsOn(UDID), { already: true });
    assert.equal(calls().filter((c) => !c.startsWith("ps ")).length, asked.length + 1);
    assert.equal(keeping(UDID), true, "its keeper is back");
  });
  rmSync(dir, { recursive: true, force: true });
});

test("a Simulator that never switched chronod off is left alone; anywhere but a NoMac phone nothing is ended", mac, async () => {
  const stock = phone(STOCK);
  await on(stock.dir, true, async () => {
    assert.deepEqual(await widgetsOn(UDID), { already: true });
    assert.deepEqual(stock.calls(), [`simctl spawn ${UDID} launchctl print-disabled system`]);
    assert.equal(keeping(UDID), false);
  });
  const local = phone(OFF);
  await on(local.dir, false, async () => {
    assert.deepEqual(await widgetsOn(UDID), { already: false });
    assert.equal(keeping(UDID), false);
    assert.ok(!local.calls().some((c) => c.startsWith("ps ")));
  });
  rmSync(stock.dir, { recursive: true, force: true });
  rmSync(local.dir, { recursive: true, force: true });
});

test("device_use without widgets asks nothing of chronod and answers as before; with widgets on it says so", mac, async () => {
  const { dir, calls } = phone(OFF);
  await on(dir, true, async () => {
    await listDevices(true);
    const plain = await deviceUse.run({ appearance: "dark" }, { waitForJobs: true });
    assert.equal(plain.isError, undefined);
    assert.equal(plain.text, `Appearance: dark.\nUsing iPhone 17 Pro (iOS 27.2, ${UDID}); the other tools use it from now on.`);
    assert.ok(!calls().some((c) => /launchctl|getenv|^ps /.test(c)), calls().join("\n"));
    const widgets = await deviceUse.run({ widgets: "on" }, { waitForJobs: true });
    assert.match(widgets.text, /^Widgets on in \d+\.\d s: apps' widgets, controls and Live Activities are drawn; Apple's own widgets stay off\.\nUsing iPhone 17 Pro/);
    writeFileSync(join(dir, "disabled"), ON);
    const again = await deviceUse.run({ widgets: "on" }, { waitForJobs: true });
    assert.match(again.text, /^Widgets: on already, so apps' widgets, controls and Live Activities are drawn\.\nUsing iPhone 17 Pro/);
  });
  rmSync(dir, { recursive: true, force: true });
});

test("device_use's widgets takes on alone", () => {
  const widgets = deviceUse.inputSchema.properties.widgets as { enum?: string[] };
  assert.deepEqual(widgets.enum, ["on"]);
});
