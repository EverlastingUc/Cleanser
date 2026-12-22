# Cleanser API reference

Generated from the public TypeScript declarations.

## Plugin API

### ExtensionVersion

Version and exact dependency pin metadata for a trusted extension.

```ts
export interface ExtensionVersion {
  apiVersion?: 1;
  version?: string;
  dependencies?: readonly string[];
  dependencyVersions?: Readonly<Record<string, string>>;
}
```

### RuleSeverity

Severity assigned to findings returned by a custom rule.

```ts
export type RuleSeverity = "error" | "warning" | "info";
```

### CustomFindingInput

A rule finding before Cleanser attaches its file and location details.

```ts
export interface CustomFindingInput {
  /** Short explanation shown to the user. */
  message: string;
  /** Zero-based start offset in the source string. Defaults to the start of the file. */
  start?: number;
  /** Zero-based exclusive end offset in the source string. Defaults to `start`. */
  end?: number;
}
```

### RuleContext

Read-only project information passed to a custom rule.

```ts
export interface RuleContext {
  /** Project-relative path of the analyzed file, using forward slashes. */
  readonly filePath: string;
}
```

### CustomRuleDefinition

Input definition for one deterministic, read-only source rule.

```ts
export interface CustomRuleDefinition {
  /** Stable lowercase rule identifier using letters, digits, and hyphens. */
  id: string;
  /** Human-readable explanation of what the rule checks. */
  description: string;
  /** Finding severity. Defaults to `warning`. */
  severity?: RuleSeverity;
  /** Inspect source text and return findings without modifying it. */
  check(source: string, context: RuleContext): readonly CustomFindingInput[];
}
```

### CustomRule

Validated immutable form of a custom rule definition.

```ts
export interface CustomRule extends Required<CustomRuleDefinition> {}
```

### CustomPluginDefinition

Input definition for a named collection of custom rules.

```ts
export interface CustomPluginDefinition extends ExtensionVersion {
  /** Stable lowercase plugin identifier. */
  name: string;
  /** npm packages required by this plugin; Cleanser never installs them. */
  dependencies?: readonly string[];
  /** One or more rules exported by this plugin. */
  rules: readonly CustomRuleDefinition[];
}
```

### CustomPlugin

Validated immutable form of a custom plugin definition.

```ts
export interface CustomPlugin {
  readonly name: string;
  readonly apiVersion: 1;
  readonly version: string;
  readonly dependencyVersions: Readonly<Record<string, string>>;
  readonly dependencies: readonly string[];
  readonly rules: readonly CustomRule[];
}
```

### CustomFinding

A validated finding with a project-relative location.

```ts
export interface CustomFinding {
  readonly filePath: string;
  readonly ruleId: string;
  readonly severity: RuleSeverity;
  readonly message: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly column: number;
}
```

### defineRule

Validate and freeze a custom rule definition.

```ts
export function defineRule(rule: CustomRuleDefinition): CustomRule;
```

### definePlugin

Validate and freeze a named collection of unique custom rules.

```ts
export function definePlugin(plugin: CustomPluginDefinition): CustomPlugin;
```

### getMissingPluginDependencies

Return dependencies missing from all dependency sections of a package manifest.

```ts
export function getMissingPluginDependencies(
  plugin: CustomPlugin,
  packageJson: Record<string, unknown>,
): string[];
```

### runPlugin

Run a plugin against source text and return deterministic read-only findings.

```ts
export function runPlugin(
  plugin: CustomPlugin,
  input: { source: string; filePath: string },
): CustomFinding[];
```

### validateExtensionVersion

Validate an extension version and dependency declarations without executing it.

```ts
export function validateExtensionVersion(
  options?: ExtensionVersion,
): Readonly<Required<ExtensionVersion>>;
```

### createPluginRegistry

Register unique validated plugin identities for explicit trusted use.

```ts
export function createPluginRegistry(plugins?: readonly CustomPlugin[]): {
  readonly plugins: readonly CustomPlugin[];
  resolve(name: string): CustomPlugin | undefined;
};
```

## Language adapters

### LanguageAdapterContext

Immutable context provided to a custom language adapter.

```ts
export interface LanguageAdapterContext {
  /** Project-relative file path. */
  readonly filePath: string;
}
```

### LanguageAdapterDefinition

A custom formatter and mandatory semantic verification function.

```ts
export interface LanguageAdapterDefinition extends ExtensionVersion {
  /** Stable lowercase adapter identifier. */
  id: string;
  /** Unique lowercase file extensions, including the leading dot. */
  extensions: readonly string[];
  /** Optional short explanation of the adapter. */
  description?: string;
  /** Return formatted source without writing project files. */
  format(
    source: string,
    context: LanguageAdapterContext,
  ): string | Promise<string>;
  /** Return true only when formatting preserved the program's meaning. */
  verify(
    original: string,
    formatted: string,
    context: LanguageAdapterContext,
  ): boolean | Promise<boolean>;
}
```

### LanguageAdapter

Validated immutable language adapter.

```ts
export interface LanguageAdapter extends Required<LanguageAdapterDefinition> {
  readonly extensions: readonly string[];
}
```

### createLanguageAdapterRegistry

Create a registry that rejects duplicate IDs and file extensions.

```ts
export function createLanguageAdapterRegistry(
  adapters?: readonly LanguageAdapter[],
): {
  readonly adapters: readonly LanguageAdapter[];
  resolve(filePath: string): LanguageAdapter | undefined;
};
```

### defineLanguageAdapter

Validate and freeze a custom language adapter.

```ts
export function defineLanguageAdapter(
  adapter: LanguageAdapterDefinition,
): LanguageAdapter;
```

### formatWithLanguageAdapter

Format source and refuse output unless the adapter confirms equivalence.

```ts
export function formatWithLanguageAdapter(
  adapter: LanguageAdapter,
  source: string,
  filePath: string,
): Promise<string>;
```
