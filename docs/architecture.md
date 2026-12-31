# Architecture

The extension client starts lazily only when a Traefik-named file, a Compose file containing `traefik.*` or a Traefik service with a `command`, a recognizable file-provider document, or a Traefik CRD is opened.

The server classifies documents before parsing. Non-Traefik YAML returns an empty model. Relevant YAML is parsed with source ranges, TOML is parsed line-by-line with table tracking, and labels are restricted to the `traefik.*` spans. All label matching is case-insensitive.

`scripts/generate-catalog.cjs` downloads pinned official reference sources from the Traefik `v2.11` and `v3.8` tags. CI regenerates the JSON byte-for-byte to prevent undocumented catalog edits or upstream drift.

`server/src/cli.ts` is the entry point of the `traefik-language-server` npm package. `scripts/build-npm-package.cjs` bundles it with the server, catalogs and dependencies into `npm/out`; the VSIX does not include it.

The `check` subcommand (`server/src/check.ts`) runs the validators of the server on files. `action.yml` runs it through the npm package with the version in `package.json` at the ref of the action, so a ref with a version that is not on npm fails.

Client and server dependencies are bundled by esbuild. Only one root dependency tree is installed during development and CI; the VSIX contains no `node_modules`.
