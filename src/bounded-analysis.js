import { Worker } from "node:worker_threads";
import { SCAN_LIMITS } from "./scan-budget.js";

export async function analyzeBounded({
  root = process.cwd(),
  config,
  changedFiles,
  signal,
} = {}) {
  if (signal?.aborted) throw new Error("Cleanser operation was cancelled.");
  const limits = { ...SCAN_LIMITS, ...config?.analysis?.limits };
  const heap = Math.max(
    16,
    Math.min(4096, Math.floor(limits.max_heap_growth_bytes / (1024 * 1024))),
  );
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./bounded-analysis-worker.js", import.meta.url),
      {
        workerData: { root, changedFiles },
        resourceLimits: { maxOldGenerationSizeMb: heap },
        execArgv: [],
      },
    );
    let settled = false;
    const complete = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void worker.terminate().catch(() => {});
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () =>
      complete(new Error("Cleanser operation was cancelled."));
    const timer = setTimeout(
      () => complete(new Error("Bounded analysis exceeded its time limit.")),
      limits.max_time_ms,
    );
    worker.once("message", (message) =>
      message.error
        ? complete(new Error(message.error))
        : complete(null, message.findings),
    );
    worker.once("error", (error) =>
      complete(new Error("Bounded analysis worker failed: " + error.message)),
    );
    worker.once("exit", (code) =>
      complete(
        new Error(
          "Bounded analysis worker exited before completing (" + code + ").",
        ),
      ),
    );
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
