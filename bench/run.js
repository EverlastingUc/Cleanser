// QWEN — Phase 10 benchmark entry point.
// Usage: node bench/run.js [--json out.json]
import fs from "node:fs/promises";
import path from "node:path";
import { runAllSuites } from "./lib/suites.js";

async function main() {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  const outputPath =
    jsonIndex !== -1 && args[jsonIndex + 1]
      ? path.resolve(args[jsonIndex + 1])
      : undefined;
  const report = await runAllSuites();
  report.generatedAt = new Date().toISOString();
  const serialized = JSON.stringify(report, null, 2);
  if (outputPath) {
    await fs.writeFile(outputPath, `${serialized}\n`);
    console.log(`Benchmark report written to ${outputPath}`);
  } else {
    console.log(serialized);
  }
}

main().catch((error) => {
  console.error(error.stack ?? error.message);
  process.exitCode = 1;
});
