# GitLab CI and Bitbucket Pipelines

Cleanser can generate a starter pipeline file for GitLab CI or Bitbucket Pipelines. The generator creates a new file in the current project directory and refuses to overwrite an existing file.

These are starter templates, not remote account integrations. Cleanser does not authenticate to either provider, create projects, configure secrets, upload reports, or change your provider settings.

## Prerequisites

- Node.js 20.11 or newer.
- A project with a valid `package.json` and committed `package-lock.json`.
- Cleanser available locally in the project or from a Cleanser checkout.

Run the generator from the project root so the pipeline file is created in the correct directory.

## GitLab CI

Generate `.gitlab-ci.yml`:

```sh
cleanser ci init gitlab
```

The generated starter is:

```yaml
image: node:22
stages:
  - test
cleanser-test:
  stage: test
  script:
    - npm ci
    - npm test
    - npm run check
```

GitLab executes the three script commands in a Node.js 22 job. Add or adapt stages, services, caches, artifacts, and branch rules to match your project's pipeline. Keep the generated job name unique within your existing configuration.

## Bitbucket Pipelines

Generate `bitbucket-pipelines.yml`:

```sh
cleanser ci init bitbucket
```

The generated starter is:

```yaml
image: node:22
pipelines:
  default:
    - step:
        name: Test and check formatting
        caches:
          - node
        script:
          - npm ci
          - npm test
          - npm run check
```

Bitbucket runs the test and formatting commands in its default pipeline and uses the built-in Node cache. Add branch-specific pipelines, deployment steps, variables, or additional services as required by your repository.

## What the templates do

Both templates run the same sequence:

1. `npm ci` installs the versions pinned by the project's lockfile.
2. `npm test` runs the project's test script.
3. `npm run check` runs the Cleanser formatting check without rewriting source files.

The generator does not add dependencies to your package manifest or lockfile. It does not run `clean`, commit changes, upload SARIF, publish pull-request comments, or send source code to a remote service. A failed test or formatting check makes the provider job fail through the command's exit code.

## Safe generation behavior

Cleanser creates the target file using exclusive file creation. If `.gitlab-ci.yml` or `bitbucket-pipelines.yml` already exists, generation stops and leaves that file unchanged. The write also uses Cleanser's project write lock; an active Cleanser write operation prevents CI starter generation.

Review the generated file before committing it. To customize an existing pipeline, edit it directly rather than deleting it and rerunning the generator.

## Further configuration

The generated pipelines are intentionally minimal. Consult the provider documentation for advanced configuration:

- [GitLab CI/CD YAML syntax](https://docs.gitlab.com/ci/yaml/)
- [Bitbucket Pipelines configuration reference](https://support.atlassian.com/bitbucket-cloud/docs/bitbucket-pipelines-configuration-reference/)
