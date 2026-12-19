import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { getConfigFile, loadConfig, CONFIG_JSON_FILE } from "./config.js";
import {
  collectProjectFiles,
  isSafeProjectFile,
  withProjectWriteLock,
  writeAtomically,
} from "./cleaner.js";
import {
  approvalKeyForFile,
  approvalStatus,
  normalizeApprovalPath,
} from "./approval-policy.js";

export async function setFileApproval(root, file, status) {
  const key = normalizeApprovalPath(file);
  if (!["APPROVE", "DECLINE"].includes(status))
    throw new Error("Invalid approval status.");
  return withProjectWriteLock(root, async () => {
    const config = await loadConfig(root);
    // Only eligible regular files can be approved; stale entries can be declined.
    const files = await collectProjectFiles(root, config);
    const matching = files.filter((candidate) => {
      const relative = path.relative(root, candidate);
      return (
        approvalStatus({ approvals: { [key]: status } }, relative) === status
      );
    });
    if (matching.length > 1) {
      throw new Error(`Ambiguous approval path: ${file}`);
    }
    if (
      matching.length === 0 &&
      (status === "APPROVE" || !Object.hasOwn(config.approvals ?? {}, key))
    ) {
      throw new Error(
        `Not an included, supported regular project file: ${file}`,
      );
    }

    const name = await getConfigFile(root);
    const configPath = path.join(root, name);
    const original = await fs.readFile(configPath, "utf8");
    const mode = (await fs.stat(configPath)).mode;
    const latest = await loadConfig(root);
    if (JSON.stringify(latest) !== JSON.stringify(config)) {
      throw new Error(
        "Configuration changed during approval update; retry the command.",
      );
    }
    const document = YAML.parseDocument(original, { uniqueKeys: true });
    if (document.errors.length) throw document.errors[0];
    const raw = document.toJS();
    const existing = Object.keys(raw.cleanser.approvals ?? {}).find(
      (entry) => normalizeApprovalPath(entry) === key,
    );
    if (!document.hasIn(["cleanser", "approvals"])) {
      document.setIn(["cleanser", "approvals"], document.createNode({}));
    }
    document.setIn(["cleanser", "approvals", existing ?? key], status);
    const updated =
      name === CONFIG_JSON_FILE
        ? JSON.stringify(document.toJS(), null, 2) + "\n"
        : document.toString();
    await writeAtomically(configPath, updated, mode, async () => {
      if (
        !(await isSafeProjectFile(root, configPath)) ||
        (await fs.readFile(configPath, "utf8")) !== original
      ) {
        throw new Error(
          "Configuration changed during approval update; retry the command.",
        );
      }
      return true;
    });
    return { file: key, status };
  });
}

export async function listFileApprovals(root) {
  const config = await loadConfig(root);
  const files = await collectProjectFiles(root, config);
  const entries = files.map((file) => {
    const relative = path.relative(root, file).split(path.sep).join("/");
    return {
      file: relative,
      status: approvalStatus(config, relative),
      available: true,
    };
  });
  const available = new Set(
    entries
      .map(({ file }) => approvalKeyForFile(file))
      .filter((key) => key !== undefined),
  );
  for (const [file, status] of Object.entries(config.approvals ?? {})) {
    if (!available.has(file)) entries.push({ file, status, available: false });
  }
  return entries.sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : 0,
  );
}
