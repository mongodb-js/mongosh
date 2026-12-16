# The Mongo Shell Build System <!-- omit in toc -->

- [Releases](#releases)
  - [Publishing a new Release](#publishing-a-new-release)
  - [Writing Release Notes](#writing-release-notes)
  - [Branches and Tags](#branches-and-tags)
- [Evergreen CI](#evergreen-ci)
  - [Evergreen Triggers](#evergreen-triggers)
  - [Evergreen Stages](#evergreen-stages)
    - [Tests](#tests)
    - [Compile](#compile)
    - [Package](#package)
    - [E2E Tests](#e2e-tests)
    - [Smoke Tests](#smoke-tests)
    - [Draft](#draft)
    - [Publish](#publish)
- [Package Structure](#package-structure)

## Releases

New releases of the Mongo Shell project are created primarily on demand or when a bunch of worthy features or fixes is available. There is no fixed cycle for publishing new releases right now.

### Publishing a new Release

Execute the following steps to publish a new release:

1. Ensure there is a Jira _Release_ ticket in the [`MONGOSH` project](https://jira.mongodb.org/projects/MONGOSH) for the new release and move it to _In Progress_.
2. Verify that the Jira tickets you expect to be released are correctly mapped to the _Release_ ticket. Add any additional required documentation to the release ticket.
3. Check the benchmark results in Evergreen and compare them with the previous release. Investigate any significant regression before releasing.
4. Trigger the draft release by running:
   ```
   npm run release draft
   ```
   Follow the instructions and ensure that the new draft tag to be created matches the expected release version.
5. Wait for Evergreen to finish the build and complete the draft stage.\
   _Repeat step 4 if there are any additional changes that need to be part of the release._
6. Sync main branch of the [mongodb-js/homebrew-core](https://github.com/mongodb-js/homebrew-core/) repository with the upstream.
7. Trigger the publication of the release by running:
   ```
   npm run release publish
   ```
   Follow the instructions and verify the inferred release version is correct.
8. Wait for Evergreen to finish the publication stage. Evergreen will then automatically trigger the [`Publish npm packages` GitHub Actions workflow](https://github.com/mongodb-js/mongosh/actions/workflows/publish-npm.yml) and wait for it to complete. It only publishes packages that are not already in npm, so it is safe to re-run.
9. If the npm publish workflow failed, re-run it manually - leave the tag empty to publish the latest release.
10. Ensure that the version bump was automatically merged into main and that it is synced up with the `mongosh@x.x.x` tag.
11. Update the Jira [releases](https://jira.mongodb.org/projects/MONGOSH?selectedItem=com.atlassian.jira.jira-projects-plugin%3Arelease-page): rename `vNext` to the released version, set its release date, mark it as released, and create a new `vNext`. Check that the tickets in the release are the ones that actually shipped.
12. Edit the GitHub release notes, post an update in the `#mongosh` Slack channel (see [Writing Release Notes](#writing-release-notes)).
13. Close the Jira ticket for the release.

### Writing Release Notes

Release notes are documentation for customers and support staff, not a list of commits and tickets. Turn them into a short description of customer impact. There are several audiences:

- **GitHub release notes** (auto-generated, then edited): the occasional technically inclined user. Keep the auto-generated structure (features, bug fixes, ticket and PR links), but clean up the wording and drop internal-only entries.
- **`#mongosh` Slack announcement** and **public documentation release notes**: internal users of the CLI, TSEs, and customers. Write a short, plain-language summary of user impact, grouped by what matters most (e.g. a "Security Fixes" section first).

<details>
<summary>Example of GitHub release notes (<a href="https://github.com/mongodb-js/mongosh/releases/tag/v2.14.4">v2.14.4</a>)</summary>

```markdown
## Features

- Set ACL for directory on Windows installations (MONGOSH-2633, #2950)

## Bug Fixes

- Run redaction again on multiline history entries (MONGOSH-1880, #2949)
- deps: Updated node.js to the latest version

See an overview of all solved issues [in Jira](https://jira.mongodb.org/issues/?jql=project%20%3D%20MONGOSH%20AND%20fixVersion%20%3D%202.14.4)
```

</details>

<details>
<summary>Example of a customer-facing announcement for the same release</summary>

```markdown
**This is a security release.** We recommend that all users upgrade.

## Security Fixes

- Updated the bundled Node.js to v24.24.0, which includes security fixes. See the [Node.js December 2026 security releases](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases) for details.
- Credentials and other sensitive values entered over multiple lines are now properly redacted from the shell history. (MONGOSH-1880, #2949)
- On Windows, the mongosh installer now restricts the permissions on its installation directory. (MONGOSH-2633, #2950)
```

</details>

Guidelines:

- **Always call out security releases.** If the release includes Node.js security fixes, say so and link to the Node.js security release announcement (`https://nodejs.org/en/blog/vulnerability/...`), not the release notes of that Node.js version, since the announcement describes the vulnerabilities and their impact. Mention mongosh security fixes too.
- **Leave out purely internal tickets** (CI, flaky tests, refactors, tooling) that have no customer impact. You can briefly note that maintenance work happened, but don't list the details.
- **Describe impact, not implementation.** Avoid internal names like `cli-repl`, "Node domain module" or "shrinkwrap". For example, write "mongosh no longer prints a deprecation warning on startup" instead of "cli-repl no longer loads the deprecated Node domain module", or "npm/Homebrew installs now use the dependency versions we tested with" instead of "shrinkwrap resolution reads versions from the lockfile".

### Recovering from a Failed Publish Stage

The _Publish_ stage performs its steps in this order:

1. Bump package versions, commit, and push the `@mongosh/*` and `mongosh@<version>` tags.
2. Upload the Linux packages to the package repositories (Barque).
3. Upload the Download Center configuration.
4. Promote the GitHub release from draft to published.
5. Hand off npm publishing to the `Publish npm packages` GitHub Actions workflow.

Because the steps are ordered, a failure always happens before the GitHub release is promoted and before npm publishing starts, so a failed run never produces a publicly available release. It can still leave side effects behind: pushed package tags, a version bump commit on `main`, a draft GitHub release, and partially uploaded Linux packages. None of these prevent retrying the release.

First verify how far the run got:

- `gh release view v<version> --json isDraft`: a draft release means the release was not announced.
- `npm view mongosh@<version> version`: a 404 means npm has not been published.
- The task log: if `release_publish` failed before `mongosh: Submitting to barque complete`, only some Linux packages were uploaded. The publish stage re-submits every package on every run, so partially uploaded packages are overwritten. Barque re-signs RPMs on each submission, so their checksums change (see MONGOSH-3809); this is acceptable while the version is unreleased.

#### Retrying the Same Version

The _Publish_ stage requires the release tag to point at the commit of the most recent draft tag and re-uses that draft's artifacts (`packages/build/src/publish-mongosh.ts`). If the fix is in the publish code (e.g. `packages/build/src/barque.ts`), it must be part of a **new draft build** (re-pointing the release tag is not enough).

1. Merge the fix. Make sure the commit you draft from is the one you intend to release; anything else on `main` at that point will be included.
2. Delete **only** the release tag, both locally and on the remote:
   ```
   git tag -d v<version>
   git push origin :refs/tags/v<version>
   ```
   Keep the draft tag (`v<version>-draft.<n>`), the `mongosh@<version>`/`@mongosh/*` tags, and the draft GitHub release. Existing package tags are skipped by `pushTags()`, so the npm publish workflow still checks out the original `mongosh@<version>` revision, not the replacement draft. Use this same-version recovery only if neither the fix nor any intervening changes need to reach npm package contents or their build/publish tooling; otherwise stop here and draft a new version containing those changes.
3. Run `npm run release draft` and confirm the next draft tag (`v<version>-draft.<n+1>`) is created on the fix commit.
4. Wait for the draft stage to succeed. It replaces the assets on the existing draft GitHub release.
5. Run `npm run release publish`. It tags the draft commit `v<version>` and re-runs the publish stage, which re-submits all Linux packages (overwriting the partial uploads) and then completes Download Center, GitHub release promotion, and npm publishing.

If the fix is a code change, do not restart the old `release_publish` task: it runs the old revision and the old publish code, so it fails the same way. Retrying the same task only works when the failure was fixed outside of the repository (for example when Barque created a missing repository path).

#### If Barque Rejects the Upload

`[curator] ... problem submitting repobuilder job: 404 (Not Found): problem parsing error response: invalid character 'r' ...` means Barque does not have a repository path for the requested `distro`/`arch`/`edition`/`version` combination. If the combination is legitimately expected, file a DEVPROD ticket for the Release Infrastructure team (or ask in `#ask-devprod-release-tools`) to create the path, then retry. Otherwise fix the publish matrix (`packages/build/src/config/server-with-ppa.ts` and `packages/build/src/barque.ts`) and follow the new-draft flow above.

#### If the Version Is Already Public

If the GitHub release has been promoted or `mongosh@<version>` already exists on npm, do not delete or move its tags. If only npm dispatch or publishing failed, re-run the `Publish npm packages` workflow with the existing `mongosh@<version>` tag and dry-run disabled to publish the remaining packages. If already-public release contents need changes, cut a new patch release instead: run `npm run release draft` from `main` (or the appropriate release branch for a superseded release), choose `patch`, and publish the new version.

### Branches and Tags

Typically, a release is always created from the main branch (currently `main`). The only exception are _patch releases_, i.e. when we need to fix an issue for an already published, already superseeded release. Patch releases are created from _release branches_ that match the following pattern:

```
release/v[0-9]+\.[a-zA-Z0-9]+\.[a-zA-Z0-9]+
```

Possible values for a release branch are:

- `release/v0.8.1`
- `release/v0.8.x`
- `release/v0.x.y`

See the following image for a general overview on how we handle these branches and the corresponding tags.

![Branches and Tags](./branches-and-tags.svg)

We use two different types of tags for the automated release process: draft and release tags. A release tag has the form `v<major>.<minor>.<patch>`, e.g. `v0.8.0`. A draft tag is `v<major>.<minor>.<patch>-draft.<draft>`, e.g. `v0.8.0-draft.0`.

Draft tags are used to trigger the automated release process. Every draft tag in the end leads to the generation of _potentially_ distributable packages with compiled binaries.

Release tags are used to trigger the publication of a release and its corresponding distributable packages. A release tag must referenced the commit with the most recent draft tag for that release version (example: `v0.8.0` must reference the commit with the highest `v0.8.0-draft.x` tag).

The automated release process for publication of a release will re-use the compiled binaries and packages that were created in the most recent draft tag. Thus, every release tag requires a prior draft tag to be present. The release automation process is handled by [Evergreen](#evergreen-ci).

## Evergreen CI

The Mongo Shell project uses Evergreen for Continuous Integration and the release automation process described above. Follow [Evergreen Build](https://evergreen.mongodb.com/waterfall/mongosh) to see the waterfall for the Mongo Shell project.

For full details on the project's configuration see the Evergreen configuration file [`.evergreen.yml`](../../.evergreen.yml).

### Evergreen Triggers

Evergreen builds and _patches_ are triggered in multiple ways. The Mongo Shell project is setup to be triggered by:

- New commits on the main branch (currently `main`, i.e. _waterfall builds_
- New Pull Requests against the main branch on GitHub (i.e. _patches_)
- A new tag matching `v0.0.0-draft.0` is pushed on the main or a release branch (i.e. a draft build is triggered)
- A new tag matching `v0.0.0` is pushed on the main or a release branch (i.e. a release is to be published)

### Evergreen Stages

The following image shows an overview on the different stages of the build in Evergreen.

![Evergreen Stages](./evergreen-flow.svg)

#### Tests

The _Tests_ stage contains multiple tasks:

- Checks that the code conforms to linting guidelines
- Runs all unit tests in a matrix configuration (Node v12 and v14, server versions 4.0 / 4.2 / 4.4 / latest) as needed per package.
  _Note: Coverage is only computed after running all unit tests and combining results._
- Runs additional verification tests (VS code integration and connectivity tests)

#### Compile

The _Compile_ stage produces an executable binary (leveraging [boxednode](https://github.com/mongodb-js/boxednode)) for every target platform and uploads it to the Evergreen S3 bucket for later user.

#### Package

The _Package_ stage depends only on _Compile_ to complete successfully and not on _Tests_ to reduce overall execution time. It will download the binary executable, package it into a distributable archive (e.g. a `.deb` package or a `.zip` file) and re-upload that to Evergreen S3 for every target platform.

#### E2E Tests

The _E2E Tests_ stage depends on the _Compile_ stage to complete successfully. It will download the binary executable of the _Compile_ stage from Evergreen S3 and run JavaScript-defined E2E tests with it on all target platforms that we support.

#### Smoke Tests

The _Smoke Tests_ stage depends on the _Package_ stage to complete successfully. It will download the _packaged_ distributable and run it via Docker or SSH on different target operating systems to verify that the distributable can be installed and works as expected.

#### Draft

The _Draft_ stage depends on all three stages _Tests_, _E2E Tests_ and _Smoke Tests_ to complete successfully. _Draft_ will download all distributable packages created in the _Package_ stage and re-upload them to:

1. MongoDB Download Center: uploads to the corresponding S3 bucket without publishing the Download Center configuration.
2. GitHub Release: creates a new draft release if there is none for the release version yet and either uploads or removes and re-uploads the distributable packages. It will also generate a changelog and add it to the draft release.

#### Publish

The _Publish_ stage is independent from all other stages. As mentioned at the beginning when a release tag is pushed to the repository it will directly trigger the _Publish_ stage (a dry-run validation runs automatically once the _Draft_ stage has completed). It runs on Evergreen and does the following things:

1. Use [`curator`](https://github.com/mongodb/curator) to transfer the distributable packages from Evergreen S3 to the MongoDB PPAs.
2. Upload the full configuration to Download Center so the release is available there.
3. Promote the GitHub release created in _Draft_ to a published release.

The npm packages are published separately, by the [`Publish npm packages`](https://github.com/mongodb-js/mongosh/actions/workflows/publish-npm.yml) GitHub Actions workflow. The `mongosh` formula in the [official Homebrew repository](https://github.com/homebrew/homebrew-core) is updated automatically by Homebrew's own bot once the new version is published to npm.

## Package Structure

The package has two major purposes:

- Custom build commands to handle the stages outlined above
- Provide easy helpers to trigger the release process

See [index.ts](./src/index.ts) for the main entry point on the different commands.
