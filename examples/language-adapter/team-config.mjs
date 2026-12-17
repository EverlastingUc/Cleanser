import {
  createLanguageAdapterRegistry,
  defineLanguageAdapter,
} from "cleanser/language-adapters";

function parseEntries(source) {
  const entries = [];
  const keys = new Set();

  for (const [index, line] of source.split(/\r\n|\r|\n/u).entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const match = /^([a-z][a-z0-9_-]*)\s*=\s*(.*)$/u.exec(trimmed);
    if (!match || keys.has(match[1])) return undefined;

    keys.add(match[1]);
    entries.push([match[1], match[2].trim()]);
  }

  return entries;
}

function formatTeamConfig(source) {
  const lines = source.split(/\r\n|\r|\n/u);
  const formatted = lines.map((line, index) => {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) return line;

    const match = /^([a-z][a-z0-9_-]*)\s*=\s*(.*)$/u.exec(trimmed);
    if (!match) {
      throw new Error(`Invalid team config entry on line ${index + 1}.`);
    }

    return `${match[1]} = ${match[2].trim()}`;
  });

  return formatted.join("\n").trimEnd() + "\n";
}

function verifyTeamConfig(original, formatted) {
  const originalEntries = parseEntries(original);
  const formattedEntries = parseEntries(formatted);
  if (!originalEntries || !formattedEntries) return false;

  return JSON.stringify(originalEntries) === JSON.stringify(formattedEntries);
}

export const teamConfigAdapter = defineLanguageAdapter({
  id: "team-config",
  extensions: [".kv"],
  description: "Formats simple team key/value configuration files.",
  format: formatTeamConfig,
  verify: verifyTeamConfig,
});

export const teamConfigRegistry = createLanguageAdapterRegistry([
  teamConfigAdapter,
]);
