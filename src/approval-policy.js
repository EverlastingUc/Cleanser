// Approval keys are exact project-relative paths, never glob patterns.
export function normalizeApprovalPath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    /[\x00-\x1f\x7f:*?"<>|]/u.test(value)
  ) {
    throw new Error(
      "Approval paths must be literal project-relative file paths.",
    );
  }
  const portable = value.replace(/\\/g, "/");
  const segments = portable.split("/");
  if (
    portable.startsWith("/") ||
    segments.includes("..") ||
    portable.endsWith("/")
  ) {
    throw new Error("Approval paths must stay inside the project directory.");
  }
  const normalized = segments
    .filter((segment) => segment && segment !== ".")
    .join("/");
  if (!normalized) throw new Error("Approval requires a file path.");
  if (process.platform === "win32") {
    if (segments.some((segment) => segment !== "." && /[. ]$/u.test(segment))) {
      throw new Error("Approval paths must not contain Windows path aliases.");
    }
    return normalized.toLowerCase();
  }
  return normalized;
}

export function normalizeApprovals(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      '"cleanser.approvals" must be a mapping of file paths to APPROVE or DECLINE.',
    );
  }
  const entries = new Map();
  for (const [file, status] of Object.entries(value)) {
    const key = normalizeApprovalPath(file);
    if (entries.has(key)) throw new Error(`Duplicate approval path: ${file}`);
    if (status !== "APPROVE" && status !== "DECLINE") {
      throw new Error(
        `Invalid approval for ${file}: expected APPROVE or DECLINE.`,
      );
    }
    entries.set(key, status);
  }
  return Object.fromEntries(entries);
}

// Files discovered on disk may have names which cannot be represented as
// portable approval keys. They must remain undecided, even during status scans.
export function approvalKeyForFile(relativePath) {
  try {
    // A literal backslash in a POSIX filename must never match another path.
    if (process.platform !== "win32" && relativePath.includes("\\"))
      return undefined;
    return normalizeApprovalPath(relativePath);
  } catch {
    return undefined;
  }
}

export function approvalStatus(config, relativePath) {
  if (config.approvals === undefined) return "LEGACY";
  const key = approvalKeyForFile(relativePath);
  return key !== undefined && Object.hasOwn(config.approvals, key)
    ? config.approvals[key]
    : "UNDECIDED";
}

export function allowsAutomaticFormatting(config, relativePath) {
  const status = approvalStatus(config, relativePath);
  return status === "APPROVE" || status === "LEGACY";
}

// Diagnostic severity and permission to edit are independent decisions.
export function allowsRuleFix(config, ruleId) {
  return (
    config.rule_approvals === undefined ||
    (Object.hasOwn(config.rule_approvals, ruleId) &&
      config.rule_approvals[ruleId] === "APPROVE")
  );
}
