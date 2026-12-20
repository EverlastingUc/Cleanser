import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function validateRegister(catalogue, register, roadmap, summary) {
  const errors = [];
  const all = [...catalogue.features, ...catalogue.additionalFeatures];
  const ids = new Set();
  for (const { id, status } of all) {
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id))
      errors.push(`Invalid or duplicate feature ID #${id}`);
    ids.add(id);
    if (!["Implemented", "Partial", "Planned", "Duplicate"].includes(status))
      errors.push(`Unknown status for #${id}`);
  }
  const canonical = catalogue.features.filter((f) => f.status !== "Duplicate");
  const duplicates = catalogue.features.filter((f) => f.status === "Duplicate");
  if (
    [
      catalogue.numberedFeatureCount,
      register.numberedFeatureCount,
      register.catalogueDeclaredCounts.numbered,
    ].some((n) => n !== catalogue.features.length) ||
    [
      catalogue.canonicalFeatureCount,
      register.canonicalFeatureCount,
      register.catalogueDeclaredCounts.canonical,
    ].some((n) => n !== canonical.length) ||
    register.duplicateEntryCount !== duplicates.length
  )
    errors.push("Catalogue count mismatch");
  for (const [entries, records] of [
    [canonical, register.canonicalFeatures],
    [duplicates, register.duplicateEntries],
    [catalogue.additionalFeatures, register.additionalFeatures ?? []],
  ]) {
    const byId = new Map(records.map((r) => [r.id, r]));
    if (records.length !== entries.length || byId.size !== entries.length)
      errors.push("Invalid verification record count");
    for (const feature of entries) {
      const { id, name, status, category, notes, legacyId } = feature;
      const item = byId.get(id);
      if (
        !item ||
        item.name !== name ||
        item.catalogueStatus !== status ||
        item.category !== category ||
        item.legacyId !== legacyId
      ) {
        errors.push(`Verification mismatch for #${id}`);
        continue;
      }
      if (status === "Duplicate") {
        if (
          !canonical.some((f) => f.id === item.duplicateOf) ||
          !catalogue.relationships.some(
            (r) =>
              r.relationship === "Duplicate" &&
              r.entries[0] === item.duplicateOf &&
              r.entries[1] === id,
          )
        )
          errors.push(`Invalid duplicate target for #${id}`);
      } else if (
        !notes?.trim() ||
        item.catalogueScopeNotes !== notes ||
        !item.sourceEvidence?.length ||
        !item.testEvidence?.length
      ) {
        errors.push(`Missing or stale evidence for #${id}`);
      }
    }
  }
  const count = (status) =>
    catalogue.features.filter((f) => f.status === status).length;
  const table = new Map(
    [
      ...summary
        .split("## Historical")[0]
        .matchAll(/^\| (\w+)\s*\|\s*(\d+)\s*\|/gm),
    ].map((m) => [m[1], Number(m[2])]),
  );
  for (const status of ["Implemented", "Partial", "Planned", "Duplicate"])
    if (table.get(status) !== count(status))
      errors.push(`Incorrect ${status} count in verification summary`);
  if (
    !roadmap.includes(`${canonical.length} canonical features`) ||
    !roadmap.includes(
      `${count("Implemented")} are labelled Implemented and ${count("Partial")} Partial`,
    )
  )
    errors.push("Incorrect roadmap totals");
  return errors;
}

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
  const register = JSON.parse(
    await fs.readFile(
      new URL("../FEATURE-VERIFICATION.json", import.meta.url),
      "utf8",
    ),
  );
  const summary = await fs.readFile(
    new URL("../FEATURE-VERIFICATION.md", import.meta.url),
    "utf8",
  );
  result.errors.push(
    ...validateRegister(catalogue, register, roadmap, summary),
  );
  const evidence = new Set(
    [
      ...register.canonicalFeatures,
      ...(register.additionalFeatures ?? []),
    ].flatMap((item) => [
      ...(item.sourceEvidence ?? []),
      ...(item.testEvidence ?? []),
    ]),
  );
  for (const entry of evidence) {
    if (
      typeof entry !== "string" ||
      !/^[-.a-z0-9_/@]+$/i.test(entry) ||
      entry.startsWith("/") ||
      entry.split("/").includes("..") ||
      !(
        await fs
          .lstat(new URL("../" + entry, import.meta.url))
          .catch(() => null)
      )?.isFile()
    )
      result.errors.push("Invalid evidence path: " + entry);
  }
  if (result.errors.length) {
    console.error(result.errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Roadmap consistent. Partial: ${result.partial}; planned: ${result.planned}.`,
    );
  }
}
