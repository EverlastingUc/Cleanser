import https from "node:https";
import { selectedUrl, publicLookup } from "./documentation-url.js";

const namePattern = /^[a-z][a-z0-9-]{0,63}$/;
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const digestPattern = /^[a-f0-9]{64}$/;
const limit = 1024 * 1024;

export function registryUrl(input) {
  const url = selectedUrl(input);
  if (!url.pathname.endsWith("/index.json") || /%|\/\//.test(url.pathname))
    throw new Error("Registry URL must end in /index.json with a plain path.");
  return url;
}

export function fetchRegistryJson(
  input,
  { request = https.request, lookup = publicLookup } = {},
) {
  const url = selectedUrl(input);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        agent: false,
        family: 4,
        signal: AbortSignal.timeout(10000),
        maxHeaderSize: 16384,
        headers: { accept: "application/json", "accept-encoding": "identity" },
        lookup(host, options, callback) {
          lookup(host, callback);
        },
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          (res.headers["content-encoding"] &&
            res.headers["content-encoding"] !== "identity") ||
          Number(res.headers["content-length"] ?? 0) > limit
        ) {
          res.destroy();
          reject(
            new Error("Registry response rejected (status, encoding or size)."),
          );
          return;
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > limit) {
            reject(new Error("Registry response exceeds 1 MiB."));
            res.destroy();
          } else chunks.push(chunk);
        });
        res.once("error", reject);
        res.once("aborted", () =>
          reject(new Error("Registry response aborted.")),
        );
        res.once("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(new Error("Registry response is not valid JSON."));
          }
        });
      },
    );
    req.once("error", reject);
    req.end();
  });
}

function parseKey(key) {
  const parts = typeof key === "string" ? key.split("@") : [];
  if (
    parts.length !== 2 ||
    !namePattern.test(parts[0]) ||
    !versionPattern.test(parts[1])
  )
    throw new Error("Expected NAME@major.minor.patch.");
  return { name: parts[0], version: parts[1] };
}

function compareVersions(a, b) {
  const x = a.split(".").map(Number),
    y = b.split(".").map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function validateRegistryIndex(index) {
  if (
    !index ||
    index.schemaVersion !== 1 ||
    !Array.isArray(index.packs) ||
    index.packs.length > 2000
  )
    throw new Error("Invalid registry index.");
  const seen = new Set();
  return index.packs.map((entry) => {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      !namePattern.test(entry.name) ||
      typeof entry.version !== "string" ||
      !versionPattern.test(entry.version) ||
      typeof entry.sha256 !== "string" ||
      !digestPattern.test(entry.sha256) ||
      typeof entry.description !== "string" ||
      entry.description.length > 1000
    )
      throw new Error("Invalid registry entry.");
    const key = entry.name + "@" + entry.version;
    if (seen.has(key)) throw new Error("Duplicate registry entry: " + key);
    seen.add(key);
    return {
      name: entry.name,
      version: entry.version,
      description: entry.description,
      sha256: entry.sha256,
    };
  });
}

// Network access occurs only through these explicit commands. Installation
// remains the caller's responsibility and never activates a pack.
export async function registryOperation(
  args,
  validateBundle,
  { getJson = fetchRegistryJson } = {},
) {
  const [action, input, key] = args;
  if (
    ![
      "search",
      "remote-show",
      "remote-install",
      "update-check",
      "update",
    ].includes(action) ||
    (action === "search"
      ? args.length < 2 || args.length > 3
      : args.length !== 3)
  )
    throw new Error(
      "Expected registry URL and NAME@VERSION for pack operations.",
    );
  const url = registryUrl(input);
  const requested = action === "search" ? null : parseKey(key);
  const entries = validateRegistryIndex(await getJson(url.href));
  if (action === "search") {
    const query = (key ?? "").toLowerCase();
    return entries
      .filter((e) =>
        (e.name + " " + e.description).toLowerCase().includes(query),
      )
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, "en") ||
          compareVersions(b.version, a.version),
      );
  }
  if (action === "update" || action === "update-check") {
    const latest = entries
      .filter((e) => e.name === requested.name)
      .sort((a, b) => compareVersions(b.version, a.version))[0];
    if (!latest) throw new Error("Pack not found in registry.");
    const available = compareVersions(latest.version, requested.version) > 0;
    const result = {
      name: requested.name,
      current: requested.version,
      latest: latest.version,
      available,
    };
    if (action === "update-check" || !available) return result;
    return {
      ...result,
      bundle: await loadBundle(url, latest, validateBundle, getJson),
    };
  }
  const entry = entries.find(
    (e) => e.name === requested.name && e.version === requested.version,
  );
  if (!entry) throw new Error("Pack version not found in registry.");
  return loadBundle(url, entry, validateBundle, getJson);
}

async function loadBundle(indexUrl, entry, validateBundle, getJson) {
  const url = new URL(
    "packs/" + entry.name + "/" + entry.version + ".json",
    indexUrl,
  );
  const bundle = validateBundle(await getJson(url.href));
  if (
    bundle.name !== entry.name ||
    bundle.version !== entry.version ||
    bundle.sha256 !== entry.sha256 ||
    bundle.description !== entry.description
  )
    throw new Error("Registry bundle does not match index.");
  return bundle;
}
