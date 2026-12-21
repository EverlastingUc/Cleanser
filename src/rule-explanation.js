import { listRules } from "./analyzer.js";
import { resolveFileConfig } from "./cleaner.js";

export function explainRule(ruleId, config, relativePath) {
  const rule = listRules().find((candidate) => candidate.id === ruleId);
  if (!rule) return undefined;
  const effective =
    config && relativePath ? resolveFileConfig(config, relativePath) : config;
  return {
    ...rule,
    severity: effective?.analysis?.rules?.[rule.id] ?? rule.severity,
  };
}

const EXAMPLES = Object.freeze({
  "hardcoded-password": [
    'const password = "mySecret123";',
    "const password = process.env.PASSWORD;",
  ],
  "hardcoded-api-key": [
    'const apiKey = "embeddedKey123";',
    "const apiKey = process.env.API_KEY;",
  ],
  "unsafe-eval": ["eval(source);", "const value = JSON.parse(source);"],
  "unused-import": [
    'import { readFile } from "node:fs";\nconsole.log("ready");',
    'console.log("ready");',
  ],
  "syntax-error": ["const value = ;", "const value = 1;"],
  "private-key": [
    "// Private key stored in source",
    "// Read the key from a protected secret store.",
  ],
});

export function ruleExamples(ruleId) {
  return EXAMPLES[ruleId];
}
