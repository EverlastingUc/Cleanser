import fs from "node:fs/promises";
import path from "node:path";
import sax from "sax";
import { readCachedText } from "./file-cache.js";
import { checkDocumentationUrl, selectedUrl } from "./documentation-url.js";

function toProjectPath(root, absolutePath) {
  return path.relative(root, absolutePath).split(path.sep).join("/");
}

function parseHeadings(source) {
  const headings = [];
  const slugCounts = new Map();
  const usedSlugs = new Set();
  const lines = (source.match(/.*(?:\r\n|\r|\n|$)/gu) ?? []).filter(
    (line) => line.length > 0,
  );
  let offset = 0;
  let previousLine;
  let previousOffset = 0;
  let fence;
  function add(text, level, headingOffset) {
    const normalizedText = text
      .replace(/`([^`]*)`/g, "$1")
      .replace(/<[^>]*>/g, "")
      .trim();
    const base = normalizedText
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, "")
      .trim()
      .replace(/\s+/g, "-");
    if (!base) return;
    let occurrence = slugCounts.get(base) ?? 0;
    let slug = occurrence === 0 ? base : `${base}-${occurrence}`;
    while (usedSlugs.has(slug)) {
      occurrence++;
      slug = `${base}-${occurrence}`;
    }
    slugCounts.set(base, occurrence + 1);
    usedSlugs.add(slug);
    headings.push({
      level,
      slug,
      offset: headingOffset,
    });
  }
  for (const rawLine of lines) {
    const line = rawLine.replace(/(?:\r\n|\r|\n)$/u, "");
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/u);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = undefined;
      }
      previousLine = undefined;
      offset += rawLine.length;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      previousLine = undefined;
      offset += rawLine.length;
      continue;
    }

    const atx = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u);
    if (atx) {
      add(atx[2], atx[1].length, offset);
    } else if (previousLine !== undefined) {
      const setext = line.match(/^ {0,3}(=+|-+)\s*$/u);
      if (setext && previousLine.trim() !== "") {
        add(previousLine.trim(), setext[1][0] === "=" ? 1 : 2, previousOffset);
      }
    }
    previousLine = line;
    previousOffset = offset;
    offset += rawLine.length;
  }
  return headings;
}

// Reuse the bundled Markdown parser for escaped delimiters, nested destinations,
// reference labels and code contexts. Keep unused definitions checked as before.
async function markdownTargets(source) {
  const { parsers } = await import("prettier/plugins/markdown");
  const tree = await parsers.markdown.parse(source, { originalText: source });
  const definitions = new Map();
  const references = [];
  const targets = [];
  const anchors = new Set();
  const pending = [tree];
  while (pending.length > 0) {
    const node = pending.pop();
    const index = node.position?.start.offset;
    if (index !== undefined) {
      if (node.type === "html") {
        const parser = sax.parser(false, {
          lowercase: true,
          strictEntities: true,
        });
        parser.onopentag = (tag) => {
          if (tag.attributes.id) anchors.add(tag.attributes.id);
          if (tag.name === "a" && tag.attributes.name)
            anchors.add(tag.attributes.name);
        };
        // Parse only Markdown HTML nodes. Examples and comments are excluded.
        parser.onerror = () => parser.resume();
        parser.write(node.value).close();
      }
      if (node.type === "definition" && !definitions.has(node.identifier)) {
        definitions.set(node.identifier, { target: node.url, index });
      } else if (node.type === "link" || node.type === "image") {
        targets.push({ target: node.url, index });
      } else if (
        node.type === "linkReference" ||
        node.type === "imageReference"
      ) {
        references.push({ identifier: node.identifier, index });
      }
    }
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push(node.children[i]);
      }
    }
  }
  const used = new Set();
  for (const { identifier, index } of references) {
    const definition = definitions.get(identifier);
    if (!definition) continue;
    used.add(identifier);
    targets.push({ target: definition.target, index });
  }
  for (const [identifier, definition] of definitions) {
    if (!used.has(identifier)) targets.push(definition);
  }
  return { targets: targets.sort((a, b) => a.index - b.index), anchors };
}

function parseLocalTarget(target) {
  // URL delimiters must be interpreted before percent-decoding. Encoded
  // delimiters in a filename are ordinary path characters, not separators.
  const hashIndex = target.indexOf("#");
  const beforeFragment = hashIndex < 0 ? target : target.slice(0, hashIndex);
  const queryIndex = beforeFragment.indexOf("?");
  const rawPath =
    queryIndex < 0 ? beforeFragment : beforeFragment.slice(0, queryIndex);
  const rawFragment = hashIndex < 0 ? "" : target.slice(hashIndex + 1);
  try {
    const linkedPath = decodeURIComponent(rawPath);
    const fragment = decodeURIComponent(rawFragment);
    if (linkedPath.includes("\0") || fragment.includes("\0")) return undefined;
    return { linkedPath, fragment };
  } catch {
    return undefined;
  }
}

async function hasSafeTarget(root, targetPath) {
  const relative = path.relative(root, targetPath);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return false;
  }
  let current = root;
  const segments = relative.split(path.sep).filter(Boolean);
  if (segments.length === 0) return true;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    let stats;
    try {
      stats = await fs.lstat(current);
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EINVAL", "ENAMETOOLONG"].includes(error.code))
        return false;
      throw error;
    }
    if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile()))
      return false;
    if (index < segments.length - 1 && !stats.isDirectory()) return false;
  }
  return true;
}

function createFinding(filePath, source, offset, ruleId, message) {
  const location = source.slice(0, offset).split(/\r\n|\r|\n/);
  return {
    filePath,
    line: location.length,
    column: location.at(-1).length + 1,
    severity: "info",
    ruleId,
    message,
  };
}

export async function auditMarkdownDocuments({
  root,
  files,
  checkLink,
  checkUrl = checkDocumentationUrl,
} = {}) {
  if (checkLink !== undefined) selectedUrl(checkLink);
  let remoteChecked = false,
    remoteResult;
  const absoluteRoot = path.resolve(root);
  const documents = new Map();
  for (const filePath of files ?? []) {
    const absolutePath = path.resolve(absoluteRoot, filePath);
    if (!(await hasSafeTarget(absoluteRoot, absolutePath)))
      throw new Error("Expected a regular Markdown file inside the project.");
    const source = await readCachedText(absolutePath);
    documents.set(absolutePath, {
      filePath: toProjectPath(absoluteRoot, absolutePath),
      source,
      headings: parseHeadings(source),
      ...(await markdownTargets(source)),
    });
  }

  const findings = [];
  let headingCount = 0;
  let linkCount = 0;
  const linkedDocuments = new Set();
  for (const [absolutePath, document] of documents) {
    headingCount += document.headings.length;
    let previousLevel = 0;
    for (const heading of document.headings) {
      if (previousLevel > 0 && heading.level > previousLevel + 1) {
        findings.push(
          createFinding(
            document.filePath,
            document.source,
            heading.offset,
            "markdown-heading-level",
            `Heading level skips from H${previousLevel} to H${heading.level}.`,
          ),
        );
      }
      previousLevel = heading.level;
    }

    for (const match of document.targets) {
      const target = match.target;
      if (checkLink !== undefined && target === checkLink) {
        if (!remoteChecked) {
          remoteResult = await checkUrl(target);
          remoteChecked = true;
        }
        if (remoteResult)
          findings.push(
            createFinding(
              document.filePath,
              document.source,
              match.index,
              remoteResult === "missing"
                ? "broken-document-link"
                : "unverified-document-link",
              remoteResult === "missing"
                ? "The selected HTTPS document was not found."
                : "The selected HTTPS link could not be verified without following redirects or relaxing network restrictions.",
            ),
          );
        continue;
      }
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
      linkCount++;

      const parsed = parseLocalTarget(target);
      if (!parsed) {
        findings.push(
          createFinding(
            document.filePath,
            document.source,
            match.index,
            "broken-document-link",
            "Local Markdown link target contains invalid URL encoding or a null character.",
          ),
        );
        continue;
      }
      const { linkedPath, fragment } = parsed;
      const targetPath = linkedPath
        ? path.resolve(path.dirname(absolutePath), linkedPath)
        : absolutePath;

      if (!(await hasSafeTarget(absoluteRoot, targetPath))) {
        findings.push(
          createFinding(
            document.filePath,
            document.source,
            match.index,
            "broken-document-link",
            "Local Markdown link target does not exist inside the project.",
          ),
        );
        continue;
      }

      if (targetPath !== absolutePath && documents.has(targetPath)) {
        linkedDocuments.add(targetPath);
      }
      if (fragment) {
        const linkedDocument = documents.get(targetPath);
        if (
          linkedDocument &&
          !linkedDocument.anchors.has(fragment) &&
          !linkedDocument.headings.some(
            (heading) => heading.slug === fragment.toLowerCase(),
          )
        ) {
          findings.push(
            createFinding(
              document.filePath,
              document.source,
              match.index,
              "broken-document-reference",
              `Heading reference "#${fragment}" does not exist in the linked document.`,
            ),
          );
        }
      }
    }
  }

  if (checkLink !== undefined && !remoteChecked)
    throw new Error(
      "The selected HTTPS URL is absent from scanned Markdown links.",
    );
  return {
    findings,
    summary: {
      ...(remoteChecked
        ? { remoteLinkStatus: remoteResult ?? "verified" }
        : {}),
      documentCount: documents.size,
      headingCount,
      localLinkCount: linkCount,
      linkedDocumentCount: linkedDocuments.size,
      unlinkedDocumentCount: documents.size - linkedDocuments.size,
    },
  };
}
