import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function validateActionProject(workspace, project) {
  if (
    !workspace ||
    !project ||
    path.isAbsolute(project) ||
    path.win32.isAbsolute(project) ||
    /[\x00-\x1f:\\]/.test(project) ||
    project.split("/").includes("..")
  )
    throw new Error(
      "Expected a project directory relative to the GitHub workspace.",
    );
  // Match the native path used by fs.promises.realpath, including Windows
  // short names in runner temporary directories. Still lstat every child.
  let current = fs.realpathSync.native(workspace);
  for (const part of project.split("/")) {
    if (!part || part === ".") continue;
    current = path.join(current, part);
    if (!fs.lstatSync(current).isDirectory())
      throw new Error(
        "Project directory must be a real directory without symbolic links.",
      );
  }
  return current;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  validateActionProject(
    process.env.GITHUB_WORKSPACE,
    process.env.CLEANSER_PROJECT,
  );
