import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { getConfigFile, loadConfig } from "./config.js";

export async function diagnoseConfig(root, source) {
  let file;
  try {
    file = await getConfigFile(root);
  } catch (error) {
    return [{ code: "config-file", message: error.message, start: 0, end: 0 }];
  }
  if (source === undefined) {
    if ((await fs.stat(path.join(root, file))).size > 1024 * 1024)
      return [
        {
          code: "config-limit",
          message: "Configuration exceeds 1 MiB.",
          start: 0,
          end: 0,
        },
      ];
    source = await fs.readFile(path.join(root, file), "utf8");
  }
  if (Buffer.byteLength(source) > 1024 * 1024)
    return [
      {
        code: "config-limit",
        message: "Configuration exceeds 1 MiB.",
        start: 0,
        end: 0,
      },
    ];
  const document = YAML.parseDocument(source, {
    uniqueKeys: true,
    prettyErrors: false,
  });
  if (document.errors.length)
    return document.errors.slice(0, 32).map((error) => ({
      code: "config-syntax",
      message: error.message,
      start: error.pos?.[0] ?? 0,
      end: error.pos?.[1] ?? 0,
    }));
  try {
    await loadConfig(root, { allowDisabled: true, source });
    return [];
  } catch (error) {
    const result = {
      code: "config-invalid",
      message: error.message,
      start: 0,
      end: 0,
    };
    const typo = /Unknown option "([^"]+)".*Did you mean "([^"]+)"\?/.exec(
      error.message,
    );
    if (typo) {
      const parts = typo[1].split(".");
      const parent = document.getIn(parts.slice(0, -1), true);
      const wrong = parts.at(-1),
        suggestion = typo[2];
      const pair =
        YAML.isMap(parent) &&
        parent.items.find(
          (item) => YAML.isScalar(item.key) && item.key.value === wrong,
        );
      if (pair?.key?.range && !parent.has(suggestion)) {
        const [start, end] = pair.key.range;
        result.start = start;
        result.end = end;
        const original = source.slice(start, end);
        // Preserve quotes in strict JSON or quoted YAML keys. Refuse complex keys.
        const newText =
          original === wrong
            ? suggestion
            : original === JSON.stringify(wrong)
              ? JSON.stringify(suggestion)
              : original === "'" + wrong + "'"
                ? "'" + suggestion + "'"
                : undefined;
        if (newText !== undefined) {
          try {
            await loadConfig(root, {
              allowDisabled: true,
              source: source.slice(0, start) + newText + source.slice(end),
            });
            result.fix = {
              title: "Rename " + wrong + " to " + suggestion,
              start,
              end,
              newText,
            };
          } catch {
            /* More than one error: do not offer an unverified change. */
          }
        }
      }
    }
    return [result];
  }
}
