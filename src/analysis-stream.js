import { analyzeProject } from "./analyzer.js";

// A write callback is stricter than a high-water mark. There is at most one
// pending record, including when the consumer is a slow pipe.
export async function streamAnalysis({
  root = process.cwd(),
  config,
  changedFiles,
  plugin,
  output = process.stdout,
  includeFinding = () => true,
}) {
  const summary = { total: 0, info: 0, warning: 0, error: 0 };
  let failure;
  function onError(error) {
    failure = error;
  }
  output.on("error", onError);
  async function onFinding(item) {
    if (!includeFinding(item)) return;
    if (failure) throw failure;
    if (output.destroyed || output.writableEnded)
      throw new Error("Analysis output closed.");
    const line = JSON.stringify(item) + "\n";
    if (Buffer.byteLength(line) > 2_000_000)
      throw new Error("Analysis output record exceeds 2 MB.");
    await new Promise((resolve, reject) =>
      output.write(line, (error) => (error ? reject(error) : resolve())),
    );
    summary.total++;
    summary[item.severity]++;
  }
  try {
    await analyzeProject({ root, config, changedFiles, onFinding });
    if (plugin) {
      const { pluginFindings } = await import("./extensions.js");
      await pluginFindings(root, config, plugin, changedFiles, onFinding);
    }
    if (failure) throw failure;
    return summary;
  } finally {
    // Node can emit 'error' after invoking the failed write callback.
    await new Promise((resolve) => setImmediate(resolve));
    output.off("error", onError);
  }
}
