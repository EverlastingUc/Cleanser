// Deterministic PRNG (mulberry32) so every generated repository is byte-reproducible.
import fs from "node:fs/promises";
import path from "node:path";

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(random, items) {
  return items[Math.floor(random() * items.length) % items.length];
}

const MODULE_NAMES = [
  "alpha",
  "bravo",
  "charlie",
  "delta",
  "echo",
  "foxtrot",
  "golf",
  "hotel",
  "india",
  "juliet",
  "kilo",
  "lima",
  "mike",
  "november",
];

function generateModuleSource(index, random, { lines, messy }) {
  const name = `mod${index}`;
  const body = [];
  body.push(
    `export const ${name}Config = { id: ${index}, tags: ["${pick(random, MODULE_NAMES)}"] };`,
  );
  if (messy && index % 3 === 0) {
    // Intentionally unformatted constructs the formatter should normalise.
    body.push(`export   function   ${name}Helper( value ){`);
    body.push(`  let unused_flag = true`);
    body.push(`  return value ?? '${pick(random, MODULE_NAMES)}'`);
    body.push("}");
  } else {
    body.push(`export function ${name}Helper(value) {`);
    body.push(`  return value ?? "${pick(random, MODULE_NAMES)}";`);
    body.push("}");
  }
  for (let line = body.length; line < lines; line++) {
    const kind = line % 4;
    if (kind === 0) {
      body.push(
        `export const ${name}Table${line} = [${line}, ${line + 1}, ${line + 2}].map((entry) => entry * ${index + 1});`,
      );
    } else if (kind === 1) {
      body.push(`export function ${name}Step${line}(input) {`);
      body.push(
        `  if (input > ${line}) { return input - ${line}; } else { return input; }`,
      );
      body.push("}");
    } else if (kind === 2) {
      body.push(`export class ${name}Record${line} {`);
      body.push(`  constructor(value) { this.value = value; }`);
      body.push(`  describe() { return \`${name}-${line}\`; }`);
      body.push("}");
    } else {
      body.push(`// ${name} bookkeeping line ${line}`);
      body.push(
        `export const ${name}Lookup${line} = new Map([[${line}, "${pick(random, MODULE_NAMES)}"]]);`,
      );
    }
  }
  return body.join("\n") + "\n";
}

/**
 * Generate a synthetic project with `files` modules spread across nested
 * directories, relative imports between them, and optional deliberately
 * unformatted files. Returns the manifest of written paths (relative, sorted).
 */
export async function generateProject(
  root,
  {
    files = 100,
    linesPerFile = 40,
    seed = 20261217,
    messy = true,
    directories = 8,
    packageJson = false,
  } = {},
) {
  for (const [name, value] of Object.entries({
    files,
    linesPerFile,
    directories,
  })) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 5000)
      throw new RangeError(`${name} must be an integer from 1 to 5000.`);
  }
  const random = mulberry32(seed);
  await fs.mkdir(root, { recursive: true });
  const written = [];

  if (packageJson) {
    const manifest = {
      name: "synthetic-bench-project",
      version: "1.0.0",
      type: "module",
      dependencies: { yaml: "^2.9.1" },
    };
    const manifestPath = path.join(root, "package.json");
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    written.push("package.json");
  }

  const modulePaths = [];
  for (let index = 0; index < files; index++) {
    const directory = `src/dir-${index % directories}`;
    const relative = `${directory}/module-${String(index).padStart(5, "0")}.js`;
    modulePaths.push(relative);
  }

  for (let index = 0; index < files; index++) {
    const relative = modulePaths[index];
    const absolute = path.join(root, relative);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    const imports = [];
    if (index > 0) {
      const dependencyCount = Math.min(2, index);
      for (let dep = 0; dep < dependencyCount; dep++) {
        const target = modulePaths[(index - dep - 1) % modulePaths.length];
        const specifier = path.posix.relative(
          path.posix.dirname(relative),
          target,
        );
        imports.push(
          `import { mod${(index - dep - 1) % modulePaths.length}Helper } from "${specifier.startsWith(".") ? specifier : "./" + specifier}";`,
        );
      }
    }
    const source =
      imports.join("\n") +
      (imports.length ? "\n" : "") +
      generateModuleSource(index, random, {
        lines: linesPerFile,
        messy,
      });
    await fs.writeFile(absolute, source);
    written.push(relative);
  }

  return { written: written.sort(), modulePaths };
}

/** Touch a subset of files so mtime/content signatures change. */
export async function touchFiles(
  root,
  relativePaths,
  suffix = "\n// touched\n",
) {
  for (const relative of relativePaths) {
    const absolute = path.join(root, ...relative.split("/"));
    await fs.appendFile(absolute, suffix);
  }
  return relativePaths.length;
}
