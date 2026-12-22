import fs from "node:fs/promises";
import { performance } from "node:perf_hooks";

export const SCAN_LIMITS = Object.freeze({
  max_files: 10000,
  max_file_bytes: 4 * 1024 * 1024,
  max_source_bytes: 96 * 1024 * 1024,
  max_findings: 200000,
  max_time_ms: 120000,
  max_cpu_ms: 120000,
  max_rss_growth_bytes: 1024 * 1024 * 1024,
  max_heap_growth_bytes: 768 * 1024 * 1024,
});

export function validateScanLimits(limits = {}) {
  if (!limits || typeof limits !== "object" || Array.isArray(limits))
    throw new Error("cleanser.analysis.limits must be an object.");
  for (const [key, value] of Object.entries(limits)) {
    if (
      !Object.hasOwn(SCAN_LIMITS, key) ||
      !Number.isSafeInteger(value) ||
      value < 1
    )
      throw new Error(
        "Invalid analysis resource limit: " +
          key +
          ". Expected a positive safe integer for a supported limit.",
      );
  }
}

export function createScanBudget(config, signal) {
  const supplied = config.analysis?.limits ?? {};
  validateScanLimits(supplied);
  const limits = { ...SCAN_LIMITS, ...supplied };
  const start = performance.now(),
    memory = process.memoryUsage(),
    cpu = process.cpuUsage();
  const sizes = new Map();
  let bytes = 0,
    findings = 0;
  function limit(kind) {
    throw new Error(
      "Analysis resource limit exceeded: " +
        kind +
        ". No source files were changed.",
    );
  }
  function checkpoint() {
    if (signal?.aborted) throw new Error("Cleanser operation was cancelled.");
    if (performance.now() - start > limits.max_time_ms) limit("elapsed time");
    const usage = process.memoryUsage(),
      elapsedCpu = process.cpuUsage(cpu);
    if ((elapsedCpu.user + elapsedCpu.system) / 1000 > limits.max_cpu_ms)
      limit("CPU time");
    if (usage.heapUsed - memory.heapUsed > limits.max_heap_growth_bytes)
      limit("heap growth");
    if (usage.rss - memory.rss > limits.max_rss_growth_bytes)
      limit("RSS growth");
  }
  function count(file, size) {
    checkpoint();
    if (size > limits.max_file_bytes) limit("per-file bytes");
    if (sizes.has(file)) bytes -= sizes.get(file);
    sizes.set(file, size);
    bytes += size;
    if (sizes.size > limits.max_files) limit("files");
    if (bytes > limits.max_source_bytes) limit("source bytes");
  }
  return {
    checkpoint,
    discover(count) {
      checkpoint();
      if (count > limits.max_files) limit("files");
    },
    async beforeRead(file, override) {
      count(
        file,
        override === undefined
          ? (await fs.stat(file)).size
          : Buffer.byteLength(override),
      );
    },
    afterRead(file, source) {
      count(file, Buffer.byteLength(source));
    },
    finding() {
      if (++findings > limits.max_findings) limit("findings");
      checkpoint();
    },
  };
}
