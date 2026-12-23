# Versioning

Cleanser uses [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).
The version in `package.json` is the release source of truth. Release tags use
the form `vX.Y.Z` and must match that version.

## Compatibility surface

Documented CLI commands and options, configuration keys and their behavior,
public plugin and language-adapter interfaces, and supported editor integration
contracts form the public compatibility surface. Internal modules may change
without notice.

## Version increments

- Major: incompatible changes to the documented public surface.
- Minor: backward-compatible features and deprecations.
- Patch: backward-compatible fixes.

During 0.x development the public surface may change. A stable 1.0.0 release
establishes the compatibility commitment for subsequent versions. Document
breaking changes and migration steps in the changelog.

Published versions and tags should remain immutable. Correct a released defect
with a new version.
