import { parentPort, workerData } from "node:worker_threads";
import { analyzeProject } from "./analyzer.js";
import { loadConfig } from "./config.js";

try {
  const { root, changedFiles } = workerData;
  parentPort.postMessage({
    findings: await analyzeProject({
      root,
      changedFiles,
      config: await loadConfig(root),
    }),
  });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
