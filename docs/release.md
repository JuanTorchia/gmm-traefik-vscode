# Release policy

Publishing is tag-driven. Improvements accumulate on [`main`](https://github.com/JuanTorchia/gmm-traefik-vscode/commits/main) and remain under [`Unreleased`](../CHANGELOG.md#unreleased) until a stable release is prepared. Merging a change does not publish it.

## Stable cadence

- Publish at most one stable version per week, on Monday.
- Before tagging, require successful [CI](../.github/workflows/ci.yml), [CodeQL](../.github/workflows/codeql.yml), and a manually triggered [Traefik catalog drift](../.github/workflows/catalog-drift.yml) run for the commit that will be tagged.
- Only a fix for a disclosed CVE or a critical crash that prevents normal use may bypass the cadence. Record the reason, affected versions, completed checks, and any omitted checks in `CHANGELOG.md` and the GitHub release notes.
- No pre-release channel is configured. If one is added, document its registry locations and promotion criteria here and in the README before using it.

The [CI workflow](../.github/workflows/ci.yml) runs on pull requests and pushes to `main` across Linux, Windows, and macOS. It installs locked dependencies, audits dependencies, checks the generated Traefik and Gateway API catalogs and README settings, lints, type-checks, runs the unit and pinned-corpus tests, builds, packages, and inspects the VSIX. On Linux it also runs integration tests against VS Code 1.110.0 and the current stable version.

[CodeQL](../.github/workflows/codeql.yml) analyzes JavaScript and TypeScript on pull requests, pushes to `main`, and a weekly schedule. [Dependency review](../.github/workflows/dependency-review.yml) checks dependency changes in pull requests. The weekly and manually runnable [Traefik catalog drift workflow](../.github/workflows/catalog-drift.yml) downloads the latest official Traefik 3.8 reference files, checks them against the extension, and verifies the generated Traefik and Gateway API catalogs.

The [test sources](../test), [changelog](../CHANGELOG.md), and [GitHub releases](https://github.com/JuanTorchia/gmm-traefik-vscode/releases) provide the corresponding records. Contributors follow [CONTRIBUTING.md](../CONTRIBUTING.md), and vulnerability reports follow [SECURITY.md](../SECURITY.md).

## Reproduce the checks

Use Node.js 22 or newer and the committed lockfile. CI currently uses Node.js 24.

```sh
npm ci
npm audit --audit-level=low
npm run catalog:check
npm run gateway:check
npm run docs:settings:check
npm run lint
npm run compile
npm test
npm run build
VSCODE_VERSION=1.110.0 xvfb-run -a npm run test:integration
VSCODE_VERSION=stable xvfb-run -a npm run test:integration
npm run package
npm run package:check
npm run npm:check
```

`npm run check` combines the catalog, settings, lint, type-check, unit and corpus test, build, package, and package-content checks, and installs the npm language server package in an empty directory to run an LSP session against it. The integration commands require Linux with Xvfb. The catalog commands require network access to their pinned upstream sources.

Before a stable release, trigger the drift workflow on `main` and retain its public run URL:

```sh
gh workflow run catalog-drift.yml --ref main
gh run list --workflow catalog-drift.yml --branch main --limit 1
```

## Stable release procedure

1. Confirm it is Monday and no stable version has been published that week. For an emergency exception, prepare the required public record before continuing.
2. Move the relevant `Unreleased` notes in `CHANGELOG.md` under the new version and date, then bump `version` in `package.json`. Keep the tag and manifest version identical.
3. Merge the release preparation to `main` only after its pull request checks pass.
4. Confirm CI and CodeQL succeeded for the exact `main` commit to tag. Trigger Traefik catalog drift on that commit and confirm every check passed.
5. Push the `vX.Y.Z` tag for that commit. Do not publish from a local machine.

[`publish.yml`](../.github/workflows/publish.yml) publishes to the VS Code Marketplace with `vsce --azure-credential` using Microsoft Entra OIDC, then creates the GitHub release from that version's changelog section. [`publish-openvsx.yml`](../.github/workflows/publish-openvsx.yml) publishes the tagged version to Open VSX with trusted publishing. Both workflows test, build, package, and inspect the extension before publishing. [`publish-npm.yml`](../.github/workflows/publish-npm.yml) publishes the language server to npm as `traefik-language-server` with the same version once the setup below is done.

## One-time setup before the first release

- **Marketplace**: create the `marketplace` environment with variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, and add federated credentials for this repository's `marketplace` environment (classic and immutable-id subjects) to the Entra app that has publish rights on the `gmm` publisher. Run the `Check Marketplace authentication` workflow (manual) to verify it.
- **Open VSX**: the first version is published with a temporary token; afterwards register this repository and `publish-openvsx.yml` as a trusted publisher for `gmm/gmm-traefik-vscode` on open-vsx.org.
- **npm**: trusted publishing can only be configured for a package that already exists, so the first version is published by hand as a prerelease, from an up-to-date `main`:

  ```sh
  npm login
  npm ci
  npm run npm:check
  cd npm/out
  npm version prerelease --preid beta --no-git-tag-version
  npm publish --tag beta --access public
  ```

  Then, in the package settings on npmjs.com, add a GitHub Actions trusted publisher for `JuanTorchia/gmm-traefik-vscode` and `publish-npm.yml`, with the `npm publish` action allowed, and run `gh variable set NPM_PUBLISH --body true`. npm discards a trusted publisher that has not published within 2 days, so add it shortly before a stable release. Until `NPM_PUBLISH` is `true` the workflow skips its job.

## Before tagging

- `npm run catalog:check` passes (or the drift is reviewed and regenerated).
- `npm run package` and `npm run package:check` pass and the VSIX contents are reviewed.
- The JetBrains plugin pins the server bundle by source commit and SHA-256; update those pins there after server changes.

## README screenshots

`npm run demo:capture` opens a copy of `docs/demo` in a neutral temporary folder with a throwaway VS Code profile under Xvfb and writes frames to `docs/images/frames`; `npm run demo:gifs` (ImageMagick) turns them into the README screenshots and `docs/images/demo.gif`. Set `CERTVIEW_PATH` to a local CertView checkout to capture the CertView hand-off.

`docs/demo/certs/example.pem` is a self-signed demo certificate; its key is not committed. Recreate both before a capture with `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout docs/demo/certs/example.key -out docs/demo/certs/example.pem -days 730 -subj "/CN=shop.example.test/O=GMM Demo" -addext "subjectAltName=DNS:shop.example.test,DNS:www.shop.example.test" -addext "basicConstraints=critical,CA:FALSE" -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=serverAuth"`.

The **README screenshots** workflow runs the demo on pull requests that change the extension, fixtures, or published images. You can also run it manually. It pins VS Code 1.110.0 and CertView 0.16.1, checks the router outline, diagnostic and CertView CodeLens, then renders all eight stills and the animated tour. The job checks the image set, dimensions and animation frame count. For stills, the job summary shows the root-mean-square pixel difference (zero means identical). Fonts and editor rendering can vary, so reviewers can inspect both versions in the `readme-screenshot-comparison` artifact before updating the committed images.

To render into a separate directory locally, use `npm run demo:gifs -- /path/to/screenshots`. With ImageMagick 6, set `IMAGEMAGICK_CONVERT=convert`. A complete tour requires CertView during capture.


The job also checks `docs/demo-review.json`. For each still, it pairs the committed image checksum with a signature of the actual demo document and the editor data captured in that scene (such as router names, diagnostic messages and hover content). The GIF signature follows its ordered frames and delays. Changing either the published file or the captured scene requires review. After looking at both versions, keep the existing image or copy the approved captured files into `docs/images`, then run `node scripts/check-demo-review.cjs --record` after capture and generation. Commit the updated baseline with any intended image changes.
