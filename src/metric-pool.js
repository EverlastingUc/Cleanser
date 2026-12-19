import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { readFile } from "node:fs/promises";
import { isSafeProjectFile } from "./cleaner.js";
import path from "node:path";
import { inspectSourceMetrics } from "./analyzer.js";

function inspect(worker, task) {
  return new Promise((resolve, reject) => {
    function finish(error, result) {
      clearTimeout(timeout);
      worker.off("error", fail);
      worker.off("exit", exit);
      worker.off("message", complete);
      if (error) reject(error);
      else resolve(result);
    }
    const fail = (error) => finish(error);
    const exit = (code) =>
      fail(new Error("Metrics worker exited with code " + code));
    const complete = (result) => finish(null, result);
    const timeout = setTimeout(
      () => fail(new Error("Metrics worker timed out.")),
      60000,
    );
    worker.once("message", complete);
    worker.once("error", fail);
    worker.once("exit", exit);
    worker.postMessage(task);
  });
}
export async function measureFiles(
  root,
  files,
  workers = files.length < 32 ? 0 : Math.min(2, availableParallelism() - 1),
) {
  if (!Number.isInteger(workers) || workers < 0 || workers > 4)
    throw new Error("Expected 0 to 4 metrics workers.");
  let next = 0,
    stopped = false;
  const results = new Array(files.length);
  const pool = [];
  try {
    await Promise.all(
      Array.from({ length: Math.min(files.length, workers || 1) }, async () => {
        let worker;
        while (!stopped && next < files.length) {
          const index = next++,
            absolute = files[index];
          if (!(await isSafeProjectFile(root, absolute))) continue;
          const filePath = path
            .relative(root, absolute)
            .split(path.sep)
            .join("/");
          const source = await readFile(absolute, "utf8");
          if (stopped) break;
          if (workers) {
            if (!worker) {
              worker = new Worker(
                new URL("./metrics-worker.js", import.meta.url),
                {
                  execArgv: [],
                  resourceLimits: { maxOldGenerationSizeMb: 256 },
                },
              );
              pool.push(worker);
            }
            results[index] = await inspect(worker, { filePath, source });
          } else {
            try {
              results[index] = {
                filePath,
                metrics: inspectSourceMetrics(source, filePath),
              };
            } catch (error) {
              results[index] = { filePath, error: error.message };
            }
          }
        }
      }),
    );
    return results.filter(Boolean);
  } finally {
    stopped = true;
    await Promise.all(pool.map((worker) => worker.terminate()));
  }
}
