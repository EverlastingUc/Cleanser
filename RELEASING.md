# Releasing Cleanser

Release operations are performed by the maintainer. The release workflow
packages a VS Code extension and attaches it to a published GitHub release.
Package-registry publication is a separate decision and is not performed by
this workflow.

## Prepare

1. Review the intended commit and ensure its CI checks pass.
2. Update `package.json` and `package-lock.json` together to the intended
   version. Review compatibility changes under [VERSIONING.md](VERSIONING.md).
3. Update [CHANGELOG.md](CHANGELOG.md) with user-visible changes and limitations.
4. Run the checks below from a clean checkout.

```sh
npm ci
npm test
npm run check
npm run roadmap:check
npm run docs:api:check
npm audit --audit-level=high
npm run vscode:package
```

For a stable release, also run `npm run roadmap:release`. This checks roadmap
consistency and completion gates; review the actual CI results and release
artifacts as well.

## Publish

1. Commit the version and changelog updates and wait for CI on that commit.
2. Create the matching `vX.Y.Z` tag on the verified commit.
3. Draft a GitHub release using that tag and include the changelog and upgrade
   notes. Mark prereleases appropriately.
4. Publish the release. The release workflow verifies the tag, runs checks and
   uploads the VSIX.
5. Verify the workflow succeeded and the attached VSIX is available.

If packaging fails, inspect the workflow logs and fix the underlying problem.
Do not move an existing public tag to a different commit. Publish a new version
when released code needs to change.
