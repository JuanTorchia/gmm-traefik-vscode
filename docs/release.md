# Release

Publishing is tag-driven and tokenless.

1. Move the release notes in `CHANGELOG.md` under the new version with its date and bump `version` in `package.json`.
2. Merge to `main` with CI green.
3. Push a `vX.Y.Z` tag.

`publish.yml` publishes to the VS Code Marketplace with `vsce --azure-credential` (Microsoft Entra OIDC, environment `marketplace`) and creates the GitHub release with that version's CHANGELOG section; `publish-openvsx.yml` publishes the same VSIX to Open VSX with trusted publishing (`ovsx --trusted-publishing`). Both run the tests and the VSIX content check first, so a failing check never publishes.

## One-time setup before the first release

- **Marketplace**: create the `marketplace` environment with variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, and add federated credentials for this repository's `marketplace` environment (classic and immutable-id subjects) to the Entra app that has publish rights on the `gmm` publisher. Run the `Check Marketplace authentication` workflow (manual) to verify it.
- **Open VSX**: the first version is published with a temporary token; afterwards register this repository and `publish-openvsx.yml` as a trusted publisher for `gmm/gmm-traefik-vscode` on open-vsx.org.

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
