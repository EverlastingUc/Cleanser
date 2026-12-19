// Publish aggregate counts only. Never interpolate source, paths, diagnostic
// messages, or other project-controlled strings into the issue body.
const marker = "<!-- cleanser-findings-v1 -->";
const title = "Cleanser analysis findings";
async function syncFindingIssue({ github, owner, repo, report }) {
  if (
    report?.version !== "2.1.0" ||
    !Array.isArray(report.runs) ||
    !report.runs.length
  )
    throw new Error("Expected Cleanser SARIF 2.1.0.");
  const counts = { error: 0, warning: 0, note: 0 };
  for (const run of report.runs) {
    if (!Array.isArray(run.results)) throw new Error("Missing SARIF results.");
    for (const result of run.results) {
      if (!Object.hasOwn(counts, result?.level))
        throw new Error("Unexpected SARIF severity.");
      counts[result.level]++;
    }
  }
  const open = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: "open",
    creator: "github-actions[bot]",
    per_page: 100,
  });
  const existing = open.find(
    (issue) =>
      !issue.pull_request &&
      issue.user?.login === "github-actions[bot]" &&
      issue.body?.startsWith(marker + "\n"),
  );
  if (!counts.error && !counts.warning && !counts.note) {
    if (!existing) return "clean";
    await github.rest.issues.update({
      owner,
      repo,
      issue_number: existing.number,
      state: "closed",
      state_reason: "completed",
    });
    return "closed";
  }
  const body = [
    marker,
    "Automated Cleanser analysis on the default branch.",
    "",
    "Errors: " + counts.error,
    "Warnings: " + counts.warning,
    "Notes: " + counts.note,
    "",
    "See the Cleanser workflow for details.",
  ].join("\n");
  if (existing) {
    if (existing.body === body) return "unchanged";
    await github.rest.issues.update({
      owner,
      repo,
      issue_number: existing.number,
      body,
    });
    return "updated";
  }
  await github.rest.issues.create({ owner, repo, title, body });
  return "created";
}
module.exports = { syncFindingIssue };
