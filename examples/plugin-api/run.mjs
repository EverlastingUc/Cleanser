import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getMissingPluginDependencies,
  runPlugin,
} from "cleanser/plugin-api";
import { teamStyle } from "./team-style.mjs";

const exampleDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(exampleDirectory, "../..");
const packageJson = JSON.parse(
  await fs.readFile(path.join(projectRoot, "package.json"), "utf8"),
);
const missingDependencies = getMissingPluginDependencies(
  teamStyle,
  packageJson,
);

if (missingDependencies.length > 0) {
  throw new Error(
    "Install the plugin's declared dependencies in the consuming project: " +
      missingDependencies.join(", "),
  );
}

const source = [
  "export function handleRequest(): void {",
  "  debugger;",
  '  console.warn("legacy logger");',
  "}",
].join("\n");

const findings = runPlugin(teamStyle, {
  source,
  filePath: "src/example.ts",
});

console.log(
  JSON.stringify(
    {
      plugin: teamStyle.name,
      missingDependencies,
      findings,
    },
    null,
    2,
  ),
);
