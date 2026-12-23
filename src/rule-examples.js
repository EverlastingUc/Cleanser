// Illustrative examples. Some rules require project context or threshold-sized code.
export const RULE_EXAMPLES = Object.freeze({
  "sql-unbounded-write": [
    "DELETE FROM users;",
    "DELETE FROM users WHERE id = 1;",
  ],
  "sql-wildcard": ["SELECT * FROM users;", "SELECT id FROM users;"],
  "dynamic-code-review": ["Invoke-Expression $input", "Write-Output $input"],
  "incompatible-literal": ["let ready: bool = 1;", "let ready: bool = true;"],
  "toml-duplicate-key": ['name = "a"\nname = "b"', 'name = "b"'],
  "near-duplicate-code": [
    "function a(x) { const y = x + 1; return y * 2; }\nfunction b(x) { const y = x + 1; return y * 2; }",
    "function calculate(x) { const y = x + 1; return y * 2; }\nconst a = calculate;\nconst b = calculate;",
  ],
  "analysis-limit": [
    "// Input exceeds the configured analysis limit.",
    "// Split the input into smaller files and analyze again.",
  ],
  "component-compiler": [
    "<script>let value = ;</script>",
    "<script>let value = 1;</script>",
  ],
  "component-raw-html": ["<div set:html={input} />", "<div>{input}</div>"],
  "component-hydration": ["<div client:load>Hello</div>", "<div>Hello</div>"],
  "syntax-error": ["const value = ;", "const value = 1;"],
  "unused-variable": [
    "let count = 1;\nconsole.log('ready');",
    "console.log('ready');",
  ],
  "unused-constant": [
    "const count = 1;\nconsole.log('ready');",
    "const count = 1;\nconsole.log(count);",
  ],
  "unused-function": [
    "function helper() { return 1; }",
    "function helper() { return 1; }\nhelper();",
  ],
  "unused-class": ["class Item {}", "class Item {}\nnew Item();"],
  "unused-type": [
    "type Item = string;",
    "type Item = string;\nconst name: Item = 'a';",
  ],
  "unused-import": [
    "import { readFile } from 'node:fs';",
    "import { readFile } from 'node:fs';\nreadFile('a.txt', () => {});",
  ],
  "unused-parameter": [
    "function f(value) { return 1; }",
    "function f(value) { return value; }",
  ],
  "duplicate-declaration": ["let x = 1; let x = 2;", "let x = 1; x = 2;"],
  "duplicate-import": [
    "import { a } from './m.js';\nimport { b } from './m.js';",
    "import { a, b } from './m.js';",
  ],
  "import-order": [
    "import type { B } from './b';\nimport type { A } from './a';",
    "import type { A } from './a';\nimport type { B } from './b';",
  ],
  "import-grouping": [
    "// Separate import groups inconsistently.",
    "// Keep related imports together using the project convention.",
  ],
  "import-path-normalization": [
    "import x from './a/../x.js';",
    "import x from './x.js';",
  ],
  "relative-import-consistency": [
    "import a from './a';\nimport b from './b.js';",
    "import a from './a.js';\nimport b from './b.js';",
  ],
  "redundant-array-operation": ["items.map(x => x);", "items;"],
  "unreachable-code": [
    "function f() { return 1; console.log('done'); }",
    "function f() { return 1; }",
  ],
  "unused-label": [
    "unused: while (ready) { work(); }",
    "while (ready) { work(); }",
  ],
  "empty-function": [
    "function work() {}",
    "// Implement work when needed, or remove the unused function.",
  ],
  "empty-block": ["if (ready) {}", "if (ready) { work(); }"],
  "empty-catch": [
    "try { work(); } catch (error) {}",
    "try { work(); } catch (error) { report(error); }",
  ],
  "constant-condition": ["if (true) { work(); }", "work();"],
  "unnecessary-else": [
    "if (ready) return 1; else return 2;",
    "if (ready) return 1;\nreturn 2;",
  ],
  "redundant-expression": ["value;", "console.log(value);"],
  "redundant-return": [
    "function f() { work(); return; }",
    "function f() { work(); }",
  ],
  "prefer-const": [
    "let value = 1; console.log(value);",
    "const value = 1; console.log(value);",
  ],
  "prefer-let": ["var value = 1;", "let value = 1;"],
  "repeated-branch-condition": [
    "if (ready) a(); else if (ready) b();",
    "if (ready) a();",
  ],
  "unnecessary-return-await": [
    "async function f() { return await task(); }",
    "async function f() { return task(); }",
  ],
  "unnecessary-type-assertion": [
    "const x = value as string; // value already string",
    "const x = value;",
  ],
  "redundant-type-annotation": ["const x: number = 1;", "const x = 1;"],
  "redundant-parentheses": ["const x = (1);", "const x = 1;"],
  "simplify-math-expression": [
    "const x = 2 * 3 + 4;",
    "const x = (10 as number);",
  ],
  "constant-expression": ["const x = 2 + 3;", "const x = 5;"],
  "redundant-ternary": [
    "const x = ready ? true : false;",
    "const x = Boolean(ready);",
  ],
  "redundant-boolean-expression": [
    "if (ready && true) work();",
    "if (ready) work();",
  ],
  "prefer-template-literal": [
    'const s = "Hello " + name;',
    "const s = `Hello ${name}`;",
  ],
  "prefer-optional-chain": [
    "const x = user == null ? undefined : user.name;",
    "const x = user?.name;",
  ],
  "prefer-nullish-coalescing": [
    "const x = value == null ? fallback : value;",
    "const x = value ?? fallback;",
  ],
  "object-shorthand": ["const obj = { name: name };", "const obj = { name };"],
  "empty-spread": ["const obj = { ...{} };", "const obj = {};"],
  "hardcoded-api-key": [
    'const apiKey = "embeddedKey123";',
    "const apiKey = process.env.API_KEY;",
  ],
  "hardcoded-password": [
    'const password = "mySecret123";',
    "const password = process.env.PASSWORD;",
  ],
  "private-key": [
    "// A PEM private key embedded in source.",
    "// Load the key from a protected secret store.",
  ],
  "suspicious-url": [
    'link.href = "javascript:alert(1)";',
    'link.href = "https://example.com";',
  ],
  "unsafe-eval": ["eval(source);", "const value = JSON.parse(source);"],
  "unsafe-dynamic-code": [
    "new Function(source)();",
    "// Use a fixed, reviewed function.",
  ],
  "dangerous-shell-command": [
    "exec(commandFromUser);",
    "execFile('tool', [validatedArgument]);",
  ],
  "insecure-http": [
    'fetch("http://example.com");',
    'fetch("https://example.com");',
  ],
  "weak-cryptography": ["createHash('md5');", "createHash('sha256');"],
  "insecure-random": [
    "const token = Math.random();",
    "const token = crypto.randomUUID();",
  ],
  "regex-dos-risk": ["const re = /^(a+)+$/;", "const re = /^a+$/;"],
  "sql-injection-risk": [
    'db.query("SELECT * FROM users WHERE id=" + id);',
    'db.query("SELECT * FROM users WHERE id=?", [id]);',
  ],
  "xss-risk": ["element.innerHTML = input;", "element.textContent = input;"],
  "path-traversal-risk": [
    "readFile(base + '/' + input, callback);",
    "// Resolve and validate the path against the allowed directory before reading.",
  ],
  "unsafe-deserialization": [
    "yaml.load(input);",
    "// Use a safe parser with restricted schemas for untrusted input.",
  ],
  "insecure-file-permissions": [
    "chmod(file, 0o777, callback);",
    "chmod(file, 0o600, callback);",
  ],
  "high-cyclomatic-complexity": [
    "// One function with more than 10 independent paths.",
    "// Extract independent decisions into focused functions.",
  ],
  "high-cognitive-complexity": [
    "// Deeply nested decisions exceed the cognitive threshold.",
    "// Use guard clauses and extract focused functions.",
  ],
  "long-function": [
    "// A function spanning more than 50 lines.",
    "// Split distinct responsibilities into smaller functions.",
  ],
  "deep-nesting": [
    "// Control flow nested deeper than four levels.",
    "// Use guard clauses to reduce nesting.",
  ],
  "too-many-parameters": [
    "function f(a,b,c,d,e,g) {}",
    "function f(options) {}",
  ],
  "large-class": [
    "// A class spanning more than 100 lines.",
    "// Separate independent responsibilities into classes.",
  ],
  "too-many-dependencies": [
    "// A file importing more than 20 modules.",
    "// Split the file by responsibility.",
  ],
  "high-file-complexity": [
    "// Combined file complexity exceeds 100.",
    "// Split independent responsibilities into modules.",
  ],
  "duplicate-code": [
    "// Two substantial functions implement the same body.",
    "// Extract their shared behavior into a reviewed helper.",
  ],
  "broken-import": [
    "import x from './missing.js';",
    "import x from './existing.js';",
  ],
  "circular-dependency": [
    "// a.js imports b.js, which imports a.js.",
    "// Move shared code to a third module.",
  ],
  "outdated-todo": [
    "// TODO 2000-01-01: finish migration",
    "// Resolve the task or update its actual due date.",
  ],
  "fixme-comment": [
    "// FIXME: incorrect calculation",
    "// Correct the calculation and remove the resolved comment.",
  ],
  "duplicate-comment": [
    "// Calculate total\n// Calculate total",
    "// Calculate total",
  ],
  "empty-comment": ["//", "// Explain the relevant behavior."],
  "commented-out-code": [
    "// const value = 1;",
    "// Remove obsolete code or restore it if needed.",
  ],
  "missing-function-documentation": [
    "export function add(a, b) { return a + b; }",
    "/** Add two values. */\nexport function add(a, b) { return a + b; }",
  ],
  "missing-public-documentation": [
    "export const limit = 10;",
    "/** Maximum number of attempts. */\nexport const limit = 10;",
  ],
  "missing-parameter-documentation": [
    "/** Add values. */\nfunction add(a, b) {}",
    "/** Add values.\n * @param a First value.\n * @param b Second value.\n */\nfunction add(a, b) {}",
  ],
  "missing-return-documentation": [
    "/** Return the count. */\nfunction count() { return 1; }",
    "/** @returns The count. */\nfunction count() { return 1; }",
  ],
  "invalid-jsdoc": [
    "/** @param missing Value. */\nfunction f(x) {}",
    "/** @param x Value. */\nfunction f(x) {}",
  ],
});
