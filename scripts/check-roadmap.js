import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function validateRoadmap(catalogue, roadmap, release = false) {
  const errors = [];
  const partial = new Map(
    catalogue.features
      .filter((feature) => feature.status === "Partial")
      .map((feature) => [feature.id, feature]),
  );
  const seen = new Set();
  for (const match of roadmap.matchAll(/^- #(\d+) \*\*(.+?)\*\*\./gm)) {
    const id = Number(match[1]);
    if (seen.has(id)) errors.push("Duplicate roadmap entry #" + id);
    seen.add(id);
    const feature = partial.get(id);
    if (!feature) errors.push("Roadmap entry is not Partial: #" + id);
    else if (feature.name !== match[2]) errors.push("Name mismatch for #" + id);
  }
  for (const id of partial.keys()) {
    if (!seen.has(id)) errors.push("Missing roadmap entry #" + id);
  }
  const planned = catalogue.features.filter(
    (feature) => feature.status === "Planned",
  ).length;
  if (release && (partial.size || planned)) {
    errors.push(
      `Release blocked by ${partial.size} partial and ${planned} planned features.`,
    );
  }
  return { partial: partial.size, planned, errors };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const catalogue = JSON.parse(
    await fs.readFile(
      new URL("../feature-catalogue.json", import.meta.url),
      "utf8",
    ),
  );
  const roadmap = await fs.readFile(
    new URL("../ROADMAP.md", import.meta.url),
    "utf8",
  );
  const result = validateRoadmap(
    catalogue,
    roadmap,
    process.argv.includes("--release"),
  );
  if (result.errors.length) {
    console.error(result.errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Roadmap consistent. Partial: ${result.partial}; planned: ${result.planned}.`,
    );
  }
}
