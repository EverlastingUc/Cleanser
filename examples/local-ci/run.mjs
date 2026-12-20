import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const examples = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const cli = path.resolve(examples, "../src/cli.js");
const projects = ["javascript", "typescript", "toml", "xml"];

for (const project of projects) {
  for (const args of [["check"], ["analyze", "--format=json"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: path.join(examples, project),
      encoding: "utf8",
      timeout: 30000,
    });
    if (result.error || result.status !== 0) {
      console.error(
        `${project}: ${args[0]} failed`,
        result.error?.message ?? result.stderr,
      );
      process.exit(1);
    }
    if (args[0] === "analyze") {
      const findings = JSON.parse(result.stdout);
      if (findings.some((finding) => finding.severity === "error")) {
        console.error(`${project}: analysis errors`, findings);
        process.exit(1);
      }
    }
    console.log(`${project}: ${args[0]} passed`);
  }
}
