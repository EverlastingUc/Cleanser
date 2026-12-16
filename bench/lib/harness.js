// QWEN — Phase 10 benchmark harness.
// Deterministic, local-only helpers shared by the Cleanser benchmark suites.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

export const DEFAULT_TIMEOUT_MS = 120_000;

export function readPositiveInteger(name, fallback, maximum) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

export function percentile(values, fraction) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.round(fraction * (sorted.length - 1))),
  );
  return Number(sorted[index].toFixed(2));
}

export function median(values) {
  return percentile(values, 0.5);
}

export function summarize(elapsedMs) {
  const rounded = elapsedMs.map((value) => Number(value.toFixed(2)));
  return {
    runs: rounded.length,
    elapsedMs: rounded,
    minMs: Math.min(...rounded),
    maxMs: Math.max(...rounded),
    medianMs: median(rounded),
    p95Ms: percentile(rounded, 0.95),
    meanMs: Number(
      (
        rounded.reduce((total, value) => total + value, 0) / rounded.length
      ).toFixed(2),
    ),
  };
}

let activeTempDirectory;

export async function makeTempRoot(prefix = "cleanser-bench-") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  activeTempDirectory = root;
  return root;
}

export function activeTempRoot() {
  return activeTempDirectory;
}

export async function removeTempRoot(root = activeTempRoot()) {
  if (!root) return;
  await fs.rm(root, { recursive: true, force: true });
}

/** Time a single operation with monotonic precision. */
export async function timeOperation(operation) {
  const start = performance.now();
  const value = await operation();
  return { value, elapsedMs: performance.now() - start };
}

/** Measure repeated operations with an optional warmup phase. */
export async function measure(runs, operation, { warmup = 1 } = {}) {
  for (let index = 0; index < warmup; index++) await operation(index);
  const elapsedMs = [];
  let lastValue;
  for (let run = 0; run < runs; run++) {
    const { value, elapsedMs: elapsed } = await timeOperation(() =>
      operation(run),
    );
    elapsedMs.push(elapsed);
    lastValue = value;
  }
  return { summary: summarize(elapsedMs), lastValue };
}

export function rssMb() {
  return Number((process.memoryUsage.rss() / (1024 * 1024)).toFixed(1));
}

/**
 * Run a promise-producing task while sampling RSS memory on a timer.
 * Returns the task result together with peak/median sample statistics.
 */
export async function withMemorySampling(task, intervalMs = 10) {
  const samples = [];
  const timer = setInterval(
    () => samples.push(process.memoryUsage.rss()),
    intervalMs,
  );
  if (typeof timer.unref === "function") timer.unref();
  try {
    const value = await task();
    const peakBytes = Math.max(...samples, process.memoryUsage.rss());
    return {
      value,
      memory: {
        peakRssMb: Number((peakBytes / (1024 * 1024)).toFixed(1)),
        medianSampleRssMb: Number(
          (median(samples.map((bytes) => bytes / (1024 * 1024))) || 0).toFixed(
            1,
          ),
        ),
        samples: samples.length,
      },
    };
  } finally {
    clearInterval(timer);
  }
}

/** Force GC determinism where available (--expose-gc) so medians are less noisy. */
export function tryGc() {
  if (typeof globalThis.gc === "function") globalThis.gc();
}
