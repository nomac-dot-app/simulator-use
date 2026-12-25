import { setTimeout as sleep } from "node:timers/promises";

/**
 * Whether a scrolled list has come to rest, by its target's frame.
 *
 * A list dragged past its end eases back after the screen was read as still: on iOS 27.2's iPhone 17 Pro, after
 * `scroll down until` reached a list's end, the row was still moving in 10 of 12 runs, 4 to 6 points over up to 250 ms
 * (the engine named the list's area as still animating, and the read went on). A tap then went to the row's old point
 * while the list moved under it, and a touch on a moving scroll view only stops it: 6 of 12 taps were lost (December
 * 25, 2026). The target's frame is read until it reads the same twice, GAP_MS apart, MAX_MS at most.
 */
export const STEADY_GAP_MS = 150;
export const STEADY_MAX_MS = 1_500;

type Box = { x: number; y: number; width: number; height: number };

/** Two reads of a frame agree: the same to a hundredth of a point (a device pixel is a third). */
export const sameBox = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.width - b.width) < 0.01 && Math.abs(a.height - b.height) < 0.01;

export type Steadiness = {
  /** The frame read the same twice in a row before the time was up. */
  steady: boolean;
  /** It read differently at least once: what was read before the wait is out of date. */
  moved: boolean;
  reads: number;
  ms: number;
};

/**
 * Reads the target's frame (read) until two reads GAP_MS apart agree, or MAX_MS has passed. A read that finds nothing
 * is no agreement.
 */
export async function holdsPlace(
  read: () => Promise<Box | undefined>,
  options: { gapMs?: number; maxMs?: number; wait?: (ms: number) => Promise<unknown>; now?: () => number } = {},
): Promise<Steadiness> {
  const gap = options.gapMs ?? STEADY_GAP_MS, max = options.maxMs ?? STEADY_MAX_MS;
  const wait = options.wait ?? ((ms: number) => sleep(ms)), now = options.now ?? Date.now;
  const started = now();
  let was = await read(), reads = 1, moved = false;
  while (now() - started < max) {
    await wait(Math.min(gap, Math.max(1, max - (now() - started))));
    const next = await read();
    reads++;
    if (was && next && sameBox(was, next)) return { steady: true, moved, reads, ms: now() - started };
    moved = true;
    was = next;
  }
  return { steady: false, moved, reads, ms: now() - started };
}
