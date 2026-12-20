// Publish aggregate counts only. Never interpolate source, paths, diagnostic
// messages, or other project-controlled strings into the issue body.
const marker = "<!-- cleanser-findings-v1 -->";
const title = "Cleanser analysis findings";
async function synchronize({ github, owner, repo, report }) {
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
  const managed = open.filter(
    (issue) =>
      !issue.pull_request &&
      issue.user?.login === "github-actions[bot]" &&
      typeof issue.body === "string" &&
      issue.body.startsWith(marker + "\n"),
  );
  if (managed.length > 1)
    throw new Error(
      "Multiple managed Cleanser issues. Resolve duplicates before synchronization.",
    );
  const [existing] = managed;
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
async function syncFindingIssue(options) {
  try {
    return await synchronize(options);
  } catch (error) {
    // Retrying an ambiguous POST can create duplicate issues. Rerun the
    // complete read-before-write operation once GitHub permits it.
    const headers = error?.response?.headers ?? {};
    if (
      error?.status === 429 ||
      (error?.status === 403 &&
        (String(headers["x-ratelimit-remaining"]) === "0" ||
          headers["retry-after"] != null))
    ) {
      const delay = Number(headers["retry-after"]);
      throw new Error(
        "GitHub issue rate limit reached. Retry the workflow " +
          (Number.isSafeInteger(delay) && delay > 0
            ? "after " + delay + " seconds."
            : "after the rate limit resets."),
      );
    }
    if ([401, 403, 404].includes(error?.status))
      throw new Error(
        "Cannot access GitHub issues. Check repository access, enabled issues and issues: write permission.",
      );
    if (error?.status)
      throw new Error(
        "GitHub issue synchronization failed. Check the workflow permissions and GitHub service status.",
      );
    throw error;
  }
}
module.exports = { syncFindingIssue };
