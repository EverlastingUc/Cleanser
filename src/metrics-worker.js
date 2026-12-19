import { parentPort } from "node:worker_threads";
import { inspectSourceMetrics } from "./analyzer.js";
parentPort.on("message", ({ filePath, source }) => {
  try {
    parentPort.postMessage({
      filePath,
      metrics: inspectSourceMetrics(source, filePath),
    });
  } catch (error) {
    parentPort.postMessage({ filePath, error: error.message });
  }
});
