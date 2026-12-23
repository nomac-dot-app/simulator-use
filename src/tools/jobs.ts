import { setTimeout as delay } from "node:timers/promises";

import { hostPath } from "../engine/host-paths.ts";
import { elapsed, getJob, sinceEnded, waitFor } from "../engine/jobs.ts";
import { ToolError } from "../errors.ts";
import type { Tool } from "./types.ts";

const WAIT_MS = 40_000;
/** Reads of a finished job's result that answer at once; each later one waits REPEAT_WAIT_MS first. */
const QUICK_READS = 3;
/** How long a read past QUICK_READS waits: an agent stuck reading a finished job in a loop, each time the same answer, slows down. */
export const REPEAT_WAIT_MS = 10_000;
/** The wait before a repeated read; tests replace it. */
export const pace = { wait: (ms: number) => delay(ms, undefined, { ref: false }) };

const find = (id: unknown, cli: boolean) => {
  const job = getJob(id as string | undefined);
  // A CLI command waits for its own work, so it never leaves a job behind.
  if (!job && cli) throw new ToolError("On the command line each command waits for its work to end, so there is no job to follow.", "Run the command again to repeat the work.");
  if (!job) throw new ToolError(id ? `No job ${id} in this server.` : "No job has been started.", "Jobs live as long as this MCP server; start the work again if it restarted.");
  return job;
};

export const jobStatus: Tool = {
  name: "job_status",
  title: "Follow a job",
  description: "Wait up to 40 s for a job (a long build) to finish and answer with its result, or with what it is doing and its last output lines.",
  inputSchema: {
    type: "object",
    properties: { job_id: { type: "string", description: "Default: the latest job" } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  command: "job",
  positional: ["job_id"],
  async run(args, context) {
    const job = find(args.job_id, context.waitForJobs);
    const endedBefore = job.result !== undefined;
    const done = await waitFor(job, WAIT_MS);
    if (done) {
      job.reads = (job.reads ?? 0) + 1;
      // A job that ends during this call's wait answers at once, as it is.
      if (!endedBefore) return done;
      if (job.reads > QUICK_READS) await pace.wait(REPEAT_WAIT_MS);
      return { ...done, text: `${job.title} (${job.id}) ended ${sinceEnded(job)} ago. This is its final result; job_status again gives the same answer, so move on.\n${done.text}` };
    }
    const tail = job.tail.slice(-5).join("\n");
    return {
      text: `${job.title}: ${job.step}, ${elapsed(job)} so far (${job.id}).${tail ? `\nLast lines:\n${tail}` : ""}${job.log ? `\nFull log: ${hostPath(job.log)}` : ""}\nNext: job_status again, or job_cancel.`,
    };
  },
};

export const jobCancel: Tool = {
  name: "job_cancel",
  title: "Stop a job",
  description: "Stop a job, such as a build that is no longer needed.",
  inputSchema: {
    type: "object",
    properties: { job_id: { type: "string", description: "Default: the latest job" } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  command: "cancel",
  positional: ["job_id"],
  async run(args, context) {
    const job = find(args.job_id, context.waitForJobs);
    if (job.result) return { text: `${job.title} had already ${job.cancelled ? "been stopped" : "finished"}.` };
    if (!job.cancel) return { text: `${job.title} is ${job.step} and can't be stopped at this step; it ends on its own.` };
    job.cancel();
    await waitFor(job, 10_000);
    return { text: `Stopped ${job.title} after ${elapsed(job)}.` };
  },
};
