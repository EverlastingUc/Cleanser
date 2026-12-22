import fs from "node:fs/promises";
import path from "node:path";

// Select only already installed SDKs and matching reference assemblies. No
// project file, MSBuild, package restore, or toolchain installation is needed.
function versionParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  return match
    ? {
        version,
        numbers: match.slice(1, 4).map(Number),
        preview: Boolean(match[4]),
      }
    : undefined;
}

function newestFirst(a, b) {
  return (
    Number(a.preview) - Number(b.preview) ||
    b.numbers[0] - a.numbers[0] ||
    b.numbers[1] - a.numbers[1] ||
    b.numbers[2] - a.numbers[2] ||
    b.version.localeCompare(a.version, "en")
  );
}

function within(root, file) {
  if (!root) return false;
  const relative = path.relative(root, file);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(".." + path.sep) &&
      !path.isAbsolute(relative))
  );
}

async function trustedFile(file, projectRoot) {
  try {
    const actual = await fs.realpath(file);
    return !within(projectRoot, actual) && (await fs.stat(actual)).isFile();
  } catch {
    return false;
  }
}

export async function findDotnetCompiler(sdkListing, projectRoot) {
  const sdks = [];
  for (const line of sdkListing.split(/\r?\n/)) {
    const match = /^([^\s]+) \[(.+)\]$/.exec(line.trim());
    if (!match || !path.isAbsolute(match[2])) continue;
    const version = versionParts(match[1]);
    if (version) sdks.push({ ...version, directory: match[2] });
  }
  sdks.sort(newestFirst);
  for (const sdk of sdks) {
    const compiler = path.join(
      sdk.directory,
      sdk.version,
      "Roslyn",
      "bincore",
      "csc.dll",
    );
    if (!(await trustedFile(compiler, projectRoot))) continue;
    const packRoot = path.join(
      path.dirname(sdk.directory),
      "packs",
      "Microsoft.NETCore.App.Ref",
    );
    const framework = "net" + sdk.numbers.slice(0, 2).join(".");
    const versions = (await fs.readdir(packRoot).catch(() => []))
      .map(versionParts)
      .filter(
        (v) =>
          v &&
          v.numbers[0] === sdk.numbers[0] &&
          v.numbers[1] === sdk.numbers[1],
      )
      .sort(newestFirst);
    for (const pack of versions) {
      const ref = path.join(packRoot, pack.version, "ref", framework);
      const entries = (await fs.readdir(ref).catch(() => []))
        .filter((name) => name.endsWith(".dll"))
        .sort();
      if (!entries.includes("System.Runtime.dll") || entries.length > 512)
        continue;
      const references = entries.map((name) => path.join(ref, name));
      const valid = await Promise.all(
        references.map((file) => trustedFile(file, projectRoot)),
      );
      if (valid.every(Boolean)) return { compiler, references };
    }
  }
  return undefined;
}
