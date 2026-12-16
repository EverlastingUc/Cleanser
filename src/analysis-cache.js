// QWEN — Phase 10 analysis result cache.
// Content-signature keyed, bounded, in-process memoisation for project-wide
// analysis results. Deterministic and local-only: no network, no persistence,
// no AI. Invalidated by file content signatures (dev:ino:size:mtime:ctime),
// config fingerprint changes, or explicit invalidation.
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 256,
  maxBytesPerEntry: 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
});

function signature(stats) {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(
    ":",
  );
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Stable, order-independent fingerprint of a loaded Cleanser config. */
export function configFingerprint(config) {
  if (!config || typeof config !== "object") {
    throw new TypeError("A Cleanser configuration object is required.");
  }
  const stable = (value) => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort(compareText)
          .map((key) => [key, stable(value[key])]),
      );
    }
    return value;
  };
  const { _root, _editorConfigs, ...serialisable } = config;
  return JSON.stringify(stable(serialisable));
}

export class AnalysisResultCache {
  constructor(limits = {}) {
    this.limits = Object.freeze({ ...DEFAULT_LIMITS, ...limits });
    for (const [key, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new TypeError(`"${key}" must be a positive safe integer.`);
      }
    }
    this.entries = new Map();
    this.totalBytes = 0;
    this.stats = { hits: 0, misses: 0, invalidated: 0, stored: 0 };
  }

  /**
   * Compute per-file source signatures. Any difference from the cached run
   * (added, removed, modified files) invalidates the whole-run entry because
   * project-level findings may span files (duplicates, imports, cycles).
   */
  async collectSignatures(root, filePaths) {
    const absoluteRoot = path.resolve(root);
    const signatures = [];
    for (const filePath of [...filePaths].sort(compareText)) {
      const absolute = path.isAbsolute(filePath)
        ? filePath
        : path.join(absoluteRoot, filePath);
      try {
        const stats = await fs.lstat(absolute);
        signatures.push(`${path.relative(absoluteRoot, absolute)}=${signature(stats)}`);
      } catch {
        signatures.push(`${path.relative(absoluteRoot, absolute)}=missing`);
      }
    }
    return signatures.join("|");
  }

  keyFor({ scope, root, fingerprint, signatures }) {
    return `${scope}\u0000${path.resolve(root)}\u0000${fingerprint}\u0000${signatures}`;
  }

  get(entryKey) {
    const entry = this.entries.get(entryKey);
    if (!entry) {
      this.stats.misses++;
      return undefined;
    }
    this.stats.hits++;
    // Refresh recency for LRU eviction.
    this.entries.delete(entryKey);
    this.entries.set(entryKey, entry);
    return entry.value;
  }

  set(entryKey, value, bytes) {
    const size =
      bytes ?? Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
    const previous = this.entries.get(entryKey);
    if (previous) {
      this.totalBytes -= previous.bytes;
      this.entries.delete(entryKey);
    }
    if (size > this.limits.maxBytesPerEntry) return false;
    while (
      this.entries.size >= this.limits.maxEntries ||
      this.totalBytes + size > this.limits.maxTotalBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.totalBytes -= oldest.bytes;
    }
    this.entries.set(entryKey, { value, bytes: size });
    this.totalBytes += size;
    this.stats.stored++;
    return true;
  }

  /** Get-or-compute with full signature validation across runs. */
  async run({ scope, root, config, filePaths, compute }) {
    if (typeof compute !== "function") {
      throw new TypeError("An analysis cache run requires a compute function.");
    }
    const absoluteRoot = path.resolve(root);
    const fingerprint = configFingerprint(config);
    const signatures = await this.collectSignatures(absoluteRoot, filePaths);
    const entryKey = this.keyFor({
      scope,
      root: absoluteRoot,
      fingerprint,
      signatures,
    });
    const cached = this.get(entryKey);
    if (cached !== undefined) return { value: cached, cacheHit: true };
    const value = await compute();
    this.set(entryKey, value);
    return { value, cacheHit: false };
  }

  /** Drop entries under a root (all scopes) — used after writes/invalidation. */
  invalidateRoot(root) {
    const absoluteRoot = path.resolve(root);
    let removed = 0;
    for (const [key, entry] of [...this.entries]) {
      const [, storedRoot] = key.split("\u0000");
      if (storedRoot === absoluteRoot) {
        this.entries.delete(key);
        this.totalBytes -= entry.bytes;
        removed++;
      }
    }
    this.stats.invalidated += removed;
    return removed;
  }

  clear() {
    const removed = this.entries.size;
    this.entries.clear();
    this.totalBytes = 0;
    this.stats.invalidated += removed;
    return removed;
  }

  snapshotStats() {
    return {
      ...this.stats,
      entries: this.entries.size,
      totalBytes: this.totalBytes,
      limits: this.limits,
    };
  }
}

export const defaultAnalysisCache = new AnalysisResultCache();
