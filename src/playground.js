import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import {
  formatSource,
  createUnifiedDiff,
  resolveFileConfig,
  compareAstEquivalence,
} from "./cleaner.js";
import { inspectSourceAst } from "./ast-explorer.js";
import { inspectData } from "./data-analysis.js";
import { loadConfig } from "./config.js";

const MAX_REQUEST_BYTES = 1_000_000;
const EXTENSIONS = new Map([
  ["javascript", ".js"],
  ["javascriptreact", ".jsx"],
  ["typescript", ".ts"],
  ["typescriptreact", ".tsx"],
  ["json", ".json"],
  ["css", ".css"],
  ["html", ".html"],
  ["yaml", ".yaml"],
  ["markdown", ".md"],
  ["toml", ".toml"],
  ["xml", ".xml"],
  ["svg", ".svg"],
]);

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function page(nonce) {
  return String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cleanser Playground</title>
  <style nonce="${nonce}">
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0 auto; max-width: 1200px; padding: 24px; }
    header { align-items: center; display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 18px; }
    h1 { font-size: 1.4rem; margin: 0 auto 0 0; }
    button, select { font: inherit; padding: 8px 12px; }
    .panes { display: grid; gap: 16px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    label { display: grid; gap: 8px; }
    textarea { box-sizing: border-box; font: 14px/1.5 ui-monospace, monospace; min-height: 42vh; padding: 12px; resize: vertical; width: 100%; }
    pre { font: 14px/1.55 ui-monospace,monospace; white-space: pre-wrap; overflow-wrap: anywhere; padding:12px; border:1px solid currentColor; max-height: 30vh; overflow:auto; }
    h2 {font-size:1rem; margin:18px 0 6px;}
    :focus-visible {outline: 3px solid #3885ed;outline-offset: 3px;}
    #status { min-height: 1.5em; padding-top: 12px; }
    @media (max-width: 700px) { .panes { grid-template-columns: 1fr; } textarea { min-height: 38vh; } }
  </style>
</head>
<body>
  <header>
    <h1>Cleanser Playground</h1>
    <label for="language">Language</label>
    <select id="language">
      <option value="javascript">JavaScript</option>
      <option value="javascriptreact">JavaScript JSX</option>
      <option value="typescript">TypeScript</option>
      <option value="typescriptreact">TypeScript JSX</option>
      <option value="json">JSON</option>
      <option value="css">CSS</option>
      <option value="html">HTML</option>
      <option value="yaml">YAML</option>
      <option value="markdown">Markdown</option>
      <option value="toml">TOML</option>
      <option value="xml">XML</option>
      <option value="svg">SVG</option>
    </select>
    <label for="preset">Formatting</label>
    <select id="preset">
      <option value="project">Project settings</option>
      <option value="two">Two spaces, double quotes</option>
      <option value="four">Four spaces, single quotes</option>
    </select>
    <button id="format" type="button">Format</button>
    <button id="reset" type="button">Reset</button>
  </header>
  <main class="panes">
    <label>Source<textarea id="source" spellcheck="false">const answer=42</textarea></label>
    <label>Formatted output<textarea id="result" spellcheck="false" readonly></textarea></label>
  </main>
  <div id="status" role="status" aria-live="polite">Formatting runs locally and does not save project files.</div>
  <section aria-labelledby="diff-heading">
    <h2 id="diff-heading">Changes</h2>
    <pre id="diff" tabindex="0">Format to compare the two versions.</pre>
    <h2 id="diagnostics-heading">Diagnostics</h2>
    <pre id="diagnostics" aria-labelledby="diagnostics-heading" tabindex="0">No checks run.</pre>
  </section>
  <script nonce="${nonce}">
    const language = document.querySelector("#language");
    const source = document.querySelector("#source");
    const result = document.querySelector("#result");
    const status = document.querySelector("#status");
    const preset = document.querySelector("#preset");
    const diff = document.querySelector("#diff");
    const diagnostics = document.querySelector("#diagnostics");
    let revision=0;
    function clearPreview() {
      revision++;
      result.value="";
      diff.textContent="Format to compare the two versions.";
      diagnostics.textContent="No checks run.";
      status.textContent="Ready to format locally.";
    }
    source.addEventListener("input",clearPreview);
    language.addEventListener("change",clearPreview);
    preset.addEventListener("change",clearPreview);
    document.querySelector("#reset").addEventListener("click",()=>{
      source.value=source.defaultValue;
      language.value="javascript";
      preset.value="project";
      clearPreview();
      source.focus();
    });
    document.querySelector("#format").addEventListener("click", async () => {
      clearPreview();
      const current=revision;
      status.textContent = "Formatting…";
      try {
        const response = await fetch("/format", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ language: language.value, source: source.value, preset:preset.value }),
        });
        const data = await response.json();
        if(current!==revision)return;
        diagnostics.textContent=(data.diagnostics||[]).map(item=>item.line+"."+item.column+"  "+item.message).join("\n")||data.error||"No formatting diagnostics.";
        if (!response.ok) throw new Error(data.error || "Formatting failed.");
        result.value = data.formatted;
        diff.textContent=data.diff||"No differences.";
        status.textContent = "Formatted locally. Project files were not changed.";
      } catch (error) {
        if(current===revision)status.textContent = error.message;
      }
    });
  </script>
</body>
</html>`;
}

async function readJsonBody(request, response) {
  const declaredLength = Number(request.headers["content-length"] ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    sendJson(response, 413, { error: "Input is larger than the 1 MB limit." });
    request.resume();
    return undefined;
  }
  const chunks = [];
  let byteCount = 0;
  for await (const chunk of request) {
    byteCount += chunk.length;
    if (byteCount > MAX_REQUEST_BYTES) {
      sendJson(response, 413, {
        error: "Input is larger than the 1 MB limit.",
      });
      request.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    sendJson(response, 400, { error: "Request body must be valid JSON." });
    return undefined;
  }
}

export async function startPlaygroundServer({
  root = process.cwd(),
  host = "127.0.0.1",
  port = 0,
} = {}) {
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
    throw new Error(
      "The Cleanser playground only listens on loopback addresses.",
    );
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError("Playground port must be an integer from 0 to 65535.");
  }
  const absoluteRoot = path.resolve(root);
  const config = await loadConfig(absoluteRoot);
  const server = createServer(async (request, response) => {
    const expectedHost =
      (host === "::1" ? "[::1]" : host) + ":" + server.address().port;
    if (
      request.headers.host !== expectedHost ||
      (request.headers.origin &&
        request.headers.origin !== "http://" + expectedHost)
    ) {
      sendJson(response, 403, { error: "Use the local playground origin." });
      request.resume();
      return;
    }
    if (request.method === "GET" && request.url === "/") {
      const nonce = randomUUID().replaceAll("-", "");
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(page(nonce));
      return;
    }
    if (request.method === "POST" && request.url === "/format") {
      const mediaType = (request.headers["content-type"] ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (mediaType !== "application/json") {
        sendJson(response, 415, {
          error: "Content-Type must be application/json.",
        });
        request.resume();
        return;
      }
      const input = await readJsonBody(request, response).catch(() => {
        if (!response.destroyed)
          sendJson(response, 400, { error: "Incomplete request." });
      });
      if (input === undefined) return;
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        sendJson(response, 400, {
          error: "Request body must be a JSON object.",
        });
        return;
      }
      if (
        typeof input.source !== "string" ||
        typeof input.language !== "string" ||
        !EXTENSIONS.has(input.language) ||
        !["project", "two", "four"].includes(input.preset ?? "project")
      ) {
        sendJson(response, 400, {
          error: "Choose a supported language and provide source text.",
        });
        return;
      }
      if (!config.enabled) {
        sendJson(response, 409, {
          error: "Cleanser is disabled in the project configuration.",
        });
        return;
      }
      try {
        const extension = EXTENSIONS.get(input.language);
        const file = "cleanser-playground" + extension;
        const filePath = path.join(absoluteRoot, file);
        const settings = resolveFileConfig(config, file);
        if (input.preset === "two" || input.preset === "four") {
          settings.formatting.indentation = input.preset === "two" ? 2 : 4;
          settings.formatting.quote_style =
            input.preset === "two" ? "double" : "single";
        }
        let diagnostics = [];
        if ([".js", ".jsx", ".ts", ".tsx"].includes(extension)) {
          diagnostics = inspectSourceAst(input.source, file, {
            maximumDepth: 1,
          }).diagnostics.slice(0, 100);
        } else if ([".toml", ".xml", ".svg"].includes(extension)) {
          diagnostics = (await inspectData(input.source, file)).slice(0, 100);
        }
        if (diagnostics.length) {
          sendJson(response, 422, {
            error: "Fix syntax errors before formatting.",
            diagnostics,
          });
          return;
        }
        const formatted = await formatSource(input.source, filePath, settings);
        if (formatted !== input.source) {
          const result = await compareAstEquivalence(
            input.source,
            formatted,
            filePath,
            settings,
          );
          if (!result.equivalent)
            throw new Error("Source equivalence could not be verified.");
        }
        if (Buffer.byteLength(formatted) > 2_000_000)
          throw new Error("Formatted result exceeds 2 MB.");
        const diff = createUnifiedDiff(file, input.source, formatted);
        sendJson(response, 200, { formatted, diff, diagnostics });
      } catch (error) {
        sendJson(response, 422, { error: error.message.split("\n")[0] });
      }
      return;
    }
    sendJson(response, 404, { error: "Not found." });
  });

  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  return {
    server,
    url: `http://${host === "::1" ? "[::1]" : host}:${address.port}/`,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
