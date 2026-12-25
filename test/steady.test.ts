// A scrolled list's rest (src/act/steady.ts), on what a real list did after `scroll down until` (fixtures/scroll-end-rest.json).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { holdsPlace, STEADY_GAP_MS, STEADY_MAX_MS } from "../src/act/steady.ts";

type Run = { name: string; series: [number, number][] };
const runs = (JSON.parse(readFileSync(new URL("fixtures/scroll-end-rest.json", import.meta.url), "utf8")) as { runs: Run[] }).runs;

/** holdsPlace on a clock of its own, each read giving the frame as last sampled then (a read takes 5 ms). */
async function play(at: (ms: number) => number | undefined) {
  let now = 0;
  const result = await holdsPlace(async () => {
    const y = at(now);
    now += 5;
    return y === undefined ? undefined : { x: 153.333, y, width: 95.667, height: 20.333 };
  }, { wait: async (ms) => { now += ms; }, now: () => now });
  return result;
}
const sampled = (run: Run) => (ms: number) => [...run.series].reverse().find(([t]) => t <= ms)?.[1] ?? run.series[0]![1];
const lastChange = (run: Run) => run.series.reduce((last, [t, y], i) => (i && y !== run.series[i - 1]![1] ? t : last), 0);

test("a list still easing back after the screen read still is waited for until its row holds its place", async () => {
  const run = runs[0]!;
  assert.ok(lastChange(run) >= 200, `the recorded row moved until ${lastChange(run)} ms`);
  const r = await play(sampled(run));
  assert.equal(r.steady, true);
  assert.equal(r.moved, true);
  // Never called still while it still moved, and not much after it stopped.
  assert.ok(r.ms >= lastChange(run), `steady at ${r.ms} ms, the row moved until ${lastChange(run)} ms`);
  assert.ok(r.ms <= lastChange(run) + 2 * STEADY_GAP_MS + 20, `steady at ${r.ms} ms`);
});

test("a list at rest already costs one gap and two reads", async () => {
  for (const run of runs.slice(1)) {
    assert.equal(lastChange(run), 0, `${run.name}: recorded at rest`);
    const r = await play(sampled(run));
    assert.deepEqual({ steady: r.steady, moved: r.moved, reads: r.reads }, { steady: true, moved: false, reads: 2 }, run.name);
    assert.ok(r.ms <= STEADY_GAP_MS + 10, `${run.name}: ${r.ms} ms`);
  }
});

test("a list that never holds still, or a target that is not found, is waited for at most the cap", async () => {
  const moving = await play((ms) => 600 + ms / 40);
  assert.equal(moving.steady, false);
  assert.ok(moving.ms >= STEADY_MAX_MS && moving.ms <= STEADY_MAX_MS + 20, `${moving.ms} ms`);
  const gone = await play(() => undefined);
  assert.deepEqual({ steady: gone.steady, moved: gone.moved }, { steady: false, moved: true });
});
