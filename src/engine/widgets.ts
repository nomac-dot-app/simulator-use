import { join } from "node:path";

import { setting } from "../settings.ts";
import { run } from "./exec.ts";

/**
 * Widgets on a phone, when asked: device_use with widgets "on" (LIM-417, December 21, 2026).
 *
 * A NoMac phone boots without chronod, WidgetKit's host (nomac-sim's lean services, since December 3, 2026): an app's
 * widgets, controls and Live Activities are never drawn there, and every phone is lighter for it. A phone whose agent
 * asks gets chronod back, on that phone alone: enabled and started (about 1.6 s). Started, chronod launches up to 15
 * of Apple's own widget extensions (Calendar, Fitness, Maps, News, Wallet and more) and two intents extensions for them,
 * to learn what they draw, and they stay: about 230 MB on a host on macOS 27.0, at 64 to 75 MB a process on the hosts
 * on 27.2.1. None is needed for an app's own widgets, so on a NoMac phone each is ended once it has run SETTLE_S
 * seconds, at once and every KEEP_EVERY_MS while its session server runs. Measured on a host (us8, iOS 27.2, December
 * 21, 2026): chronod starts a few of them once more after the first end, then none; the widget gallery starts two
 * (Adaptive Music's) that end on their own. After that the phone runs chronod and the app's own extensions, about
 * 30 MB, and its Live Activity and widget are drawn. Ending them before they load makes chronod start them again and
 * again (Mulator, T-397), hence the wait. A session server started again (hostd's restart) looks after them again at
 * the next device_use with widgets on. A phone that never asks is not touched: its answers and its processes are as
 * before.
 */
export const WIDGETKIT = "com.apple.widgetkit-extension";
/** The extension points of Apple's that chronod starts and an app's widgets never need: WidgetKit's and the intents' (a
 * widget's configuration, Calendar's and News's). */
const ENDED_POINTS = new Set([WIDGETKIT, "com.apple.intents-service"]);
const CHRONOD = "com.apple.chronod";
/** How long one of Apple's widget extensions runs before it is ended, and how often a phone with widgets on is looked at. */
export const SETTLE_S = 20;
export const KEEP_EVERY_MS = 15_000;

const simctl = (args: string[], timeoutMs = 30_000) => run("xcrun", ["simctl", ...args], { timeoutMs });

/** How launchctl's print-disabled lists a service: "label" => disabled or enabled (older systems print true or false). */
export function serviceState(printed: string, label: string): "disabled" | "enabled" | undefined {
  for (const line of printed.split("\n")) {
    const match = /^\s*"([^"]+)"\s*=>\s*(\w+)/.exec(line);
    if (match?.[1] === label) return match[2] === "disabled" || match[2] === "true" ? "disabled" : "enabled";
  }
  return undefined;
}

export type Proc = { pid: number; ppid: number; seconds: number; command: string };

/** ps's elapsed time, [[dd-]hh:]mm:ss, in seconds. */
export function elapsed(etime: string): number {
  const [days, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
  return Number(days) * 86_400 + rest!.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

/** ps -o pid=,ppid=,etime=,command= read line by line. */
export function parseProcesses(printed: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of printed.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(.+)$/.exec(line);
    if (match) procs.push({ pid: Number(match[1]), ppid: Number(match[2]), seconds: elapsed(match[3]!), command: match[4]! });
  }
  return procs;
}

/** The .appex folder a process runs from, if it runs from one: its path up to the .appex (paths hold spaces). */
export const appexOf = (command: string): string | undefined => /^(\/.*?\.appex)\//.exec(command)?.[1];

const points = new Map<string, Promise<boolean>>();
/** Whether an extension's point is one of ENDED_POINTS, by its Info.plist; read once per path. */
function isEnded(appex: string): Promise<boolean> {
  let known = points.get(appex);
  if (!known) {
    const plist = join(appex, "Info.plist");
    const point = (key: string) => run("plutil", ["-extract", key, "raw", "-o", "-", plist], { timeoutMs: 10_000 }).then((r) => r.stdout.trim(), () => "");
    known = point("NSExtension.NSExtensionPointIdentifier").then(async (p) => ENDED_POINTS.has(p || (await point("EXAppExtensionAttributes.EXExtensionPointIdentifier"))));
    points.set(appex, known);
  }
  return known;
}

/**
 * Apple's own widget, control and widget-intents extensions running on a phone: processes its launchd_sim started from
 * an .appex inside the phone's runtime (root), whose extension point is in ENDED_POINTS. An app's own extensions live in
 * the phone's data, never in the runtime, so they are never among them.
 */
export async function appleWidgets(procs: Proc[], udid: string, root: string): Promise<Proc[]> {
  const launchd = procs.find((p) => /^\S*launchd_sim /.test(p.command) && p.command.includes(`/${udid}/`));
  if (!launchd || !root) return [];
  const found: Proc[] = [];
  for (const p of procs) {
    if (p.ppid !== launchd.pid) continue;
    const appex = appexOf(p.command);
    if (appex?.startsWith(`${root}/`) && (await isEnded(appex))) found.push(p);
  }
  return found;
}

/** This user's processes (on a NoMac phone, the user's one phone and its host-side helpers). */
const processes = async () =>
  parseProcesses((await run("ps", ["-x", "-ww", "-o", "pid=,ppid=,etime=,command="], { timeoutMs: 10_000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } })).stdout);

const roots = new Map<string, Promise<string>>();
const runtimeRoot = (udid: string) => {
  let root = roots.get(udid);
  if (!root) {
    root = simctl(["getenv", udid, "SIMULATOR_ROOT"]).then((r) => r.stdout.trim().replace(/\/+$/, ""));
    roots.set(udid, root);
    root.catch(() => roots.delete(udid));
  }
  return root;
};

/** Ends Apple's widget extensions on a phone that have run at least SETTLE_S seconds; answers how many. Never throws. */
export async function endAppleWidgets(udid: string, signal: (pid: number) => void = (pid) => process.kill(pid, "SIGTERM")): Promise<number> {
  try {
    const settled = (await appleWidgets(await processes(), udid, await runtimeRoot(udid))).filter((p) => p.seconds >= SETTLE_S);
    let ended = 0;
    for (const p of settled) {
      try {
        signal(p.pid);
        ended++;
      } catch {
        // Gone already.
      }
    }
    return ended;
  } catch {
    return 0;
  }
}

const kept = new Map<string, ReturnType<typeof setInterval>>();
/** On a NoMac phone with widgets on: Apple's widget extensions ended now and every KEEP_EVERY_MS, while this server runs. */
function keep(udid: string): void {
  if (!setting("HOSTED") || kept.has(udid)) return;
  let busy = false;
  const look = () => {
    if (busy) return;
    busy = true;
    void endAppleWidgets(udid).finally(() => (busy = false));
  };
  const timer = setInterval(look, KEEP_EVERY_MS);
  timer.unref();
  kept.set(udid, timer);
  look();
}
/** Whether this server looks after a phone's widgets (tests). */
export const keeping = (udid: string) => kept.has(udid);
export function stopKeeping(): void {
  for (const timer of kept.values()) clearInterval(timer);
  kept.clear();
}
/** All of it forgotten, the runtimes' paths too (tests). */
export function resetWidgets(): void {
  stopKeeping();
  roots.clear();
}

/**
 * Widgets on for a phone: chronod enabled and started where it was switched off (a NoMac phone), and, on a NoMac phone,
 * Apple's own widget extensions kept off. already: chronod was on before (a Simulator anywhere else, or asked before).
 */
export async function widgetsOn(udid: string): Promise<{ already: boolean }> {
  const state = serviceState((await simctl(["spawn", udid, "launchctl", "print-disabled", "system"])).stdout, CHRONOD);
  if (state !== "disabled") {
    // Enabled by an earlier call (this server may have restarted since): its keeper again; never switched off: nothing to do.
    if (state === "enabled") keep(udid);
    return { already: true };
  }
  await simctl(["spawn", udid, "launchctl", "enable", `system/${CHRONOD}`]);
  const plist = join(await runtimeRoot(udid), "System/Library/LaunchDaemons", `${CHRONOD}.plist`);
  await simctl(["spawn", udid, "launchctl", "bootstrap", "system", plist]).catch(async (error) => {
    // Loaded already (a call cut off after its bootstrap): the same as loaded now.
    await simctl(["spawn", udid, "launchctl", "print", `system/${CHRONOD}`]).catch(() => {
      throw error;
    });
  });
  // Started now, not at the app's first widget: what it starts of Apple's is ended before the agent's work begins.
  await simctl(["spawn", udid, "launchctl", "kickstart", `system/${CHRONOD}`]).catch(() => undefined);
  keep(udid);
  return { already: false };
}
