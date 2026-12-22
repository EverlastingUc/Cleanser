import { printHelp } from "./cli.js";
const escape = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function capture(command) {
  const chunks = [];
  printHelp(command, (...args) => chunks.push(args.join(" ")));
  return chunks.join("\n").trim();
}
export function renderCommandReference() {
  const overview = capture(undefined);
  const entries = [
    ...overview.matchAll(/^  cleanser ([a-z][a-z-]*)\s+(.+)$/gm),
  ];
  const sections = entries.map(([, command, description]) => {
    const help = capture(command);
    if (help === overview)
      throw new Error("Missing command-specific help: " + command);
    return { command, description, help };
  });
  return { overview, sections };
}
export function renderCommandSite() {
  const { overview, sections } = renderCommandReference();
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cleanser documentation</title><style>body{font:16px system-ui;max-width:72rem;margin:2rem auto;padding:0 1rem;color:#222}pre{overflow:auto;background:#eee;padding:1rem;white-space:pre-wrap}nav ul{columns:3}a{color:#24579a}section{margin:2rem 0}@media(max-width:550px){nav ul{columns:1}}</style></head><body>',
    '<h1>Cleanser documentation</h1><p>Offline command reference generated from the installed CLI. Run Cleanser in a configured project.</p><p><a href="../api/index.html">API reference</a> · <a href="../cli-reference.md">Usage examples</a> · <a href="../analysis-and-recovery.md">Analysis and safety</a> · <a href="../lsp-clients.md">Editors</a></p>',
    '<nav aria-label="Command index"><ul>',
    ...sections.map(
      ({ command, description }) =>
        `<li><a href="#${escape(command)}">${escape(command)}</a> — ${escape(description)}</li>`,
    ),
    "</ul></nav><main><h2>General usage</h2><pre>" +
      escape(overview) +
      "</pre>",
    ...sections.map(
      ({ command, help }) =>
        `<section id="${escape(command)}"><h2>cleanser ${escape(command)}</h2><pre>${escape(help)}</pre></section>`,
    ),
    "</main></body></html>",
  ].join("\n");
}
