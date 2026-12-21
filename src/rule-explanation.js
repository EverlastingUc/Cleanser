import { RULE_EXAMPLES } from "./rule-examples.js";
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

export function ruleExamples(ruleId) {
  return RULE_EXAMPLES[ruleId];
}
