import { formatWithLanguageAdapter } from "cleanser/language-adapters";
import { teamConfigRegistry } from "./team-config.mjs";

const source = [
  "# Team settings",
  "name= team-samurai",
  "retries   =   3",
].join("\n");

const adapter = teamConfigRegistry.resolve("config/team.kv");
if (!adapter) {
  throw new Error("No language adapter is registered for config/team.kv.");
}

const formatted = await formatWithLanguageAdapter(
  adapter,
  source,
  "config/team.kv",
);

process.stdout.write(formatted);
