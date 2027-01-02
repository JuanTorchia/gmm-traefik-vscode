# Traefik Configuration: Linter for YAML, TOML, Docker Labels & CRDs

[![Version](https://img.shields.io/visual-studio-marketplace/v/gmm.gmm-traefik-vscode?logo=visualstudiocode)](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-traefik-vscode)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/gmm.gmm-traefik-vscode)](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-traefik-vscode)
[![CI](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/ci.yml)
[![CodeQL](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/codeql.yml/badge.svg)](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/JuanTorchia/gmm-traefik-vscode?style=social)](https://github.com/JuanTorchia/gmm-traefik-vscode)

**Traefik Proxy configuration intelligence with a real language server.** Completion, official-reference hover, diagnostics and an outline for static configuration, file-provider routing, Docker/Compose/Swarm labels and Traefik Kubernetes CRDs, for Traefik 2.11 and 3.8.

Works in VS Code and every Open VSX editor (VSCodium, Cursor, Windsurf, Gitpod, Eclipse Theia).

Built and maintained by [Juan Torchia](https://github.com/JuanTorchia) as part of [GMM Software Solutions](https://gmmhub.net/products/traefik-vscode?utm_source=extension-readme&utm_medium=listing&utm_campaign=listing-links-202612&utm_content=traefik-vscode-product).

![Tour: diagnostics, hover docs, completion, Docker labels and certificates](docs/images/demo.gif)

---

## Install

- [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-traefik-vscode) — choose **Install** or search for **Traefik** in Extensions.
- [Open VSX Registry](https://open-vsx.org/extension/gmm/gmm-traefik-vscode) — for VSCodium, Cursor, Windsurf, Gitpod and Eclipse Theia.
- [GMM Hub product page](https://gmmhub.net/products/traefik-vscode?utm_source=github&utm_medium=readme&utm_campaign=traefik-vscode).
- [JetBrains sibling plugin](https://plugins.jetbrains.com/plugin/37070-traefik-config-gmm-) — for IntelliJ IDEA, WebStorm, PyCharm, GoLand and other JetBrains IDEs.

Open source on GitHub. If it helps you, [a star](https://github.com/JuanTorchia/gmm-traefik-vscode) helps others find it. Run **Traefik Config (GMM): Star on GitHub / Report an Issue** from the Command Palette to star the repository, report an issue or open Discussions.

Requires VS Code **1.110.0 or newer**. The extension supports Traefik **2.11** and **3.8** and runs its bundled language server with Node.js supplied by the editor.

## Quality evidence and release cadence

Changes accumulate on [`main`](https://github.com/JuanTorchia/gmm-traefik-vscode/commits/main) and under [Unreleased](CHANGELOG.md#unreleased) without publishing a version for every merge. Stable releases are limited to at most one per week, on Mondays. Before a stable tag is created, its commit must have successful [CI](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/ci.yml), [CodeQL](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/codeql.yml), and manually triggered [Traefik catalog drift](https://github.com/JuanTorchia/gmm-traefik-vscode/actions/workflows/catalog-drift.yml) results. CI includes unit and pinned-corpus tests, integration tests on the minimum and current VS Code versions, generated catalog checks, and VSIX inspection.

Only a fix for a disclosed CVE or a critical crash that prevents normal use may bypass that cadence. The exception and completed checks must be recorded in the changelog and release notes. No pre-release channel is configured. See the [release policy](docs/release.md), [development commands](#development), [changelog](CHANGELOG.md), [releases](https://github.com/JuanTorchia/gmm-traefik-vscode/releases), [contribution guide](CONTRIBUTING.md), and [security policy](SECURITY.md) for the records and procedures.

## Feature guide and examples

| Feature | Try it in | Expected result |
| --- | --- | --- |
| Static diagnostics, hover and completion | [`examples/static/traefik.yml`](examples/static/traefik.yml) | Detects the intentionally exposed dashboard and explains official keys. |
| Kubernetes Gateway provider | [YAML](examples/gateway-provider/traefik.yml) · [TOML](examples/gateway-provider/traefik.toml) | Traefik 3.8 flags conflicting `gatewayClass` and `labelSelector` values and warns about legacy selectors. |
| Dynamic routers, references, outline and navigation | [`examples/dynamic/routes.yml`](examples/dynamic/routes.yml) | Lists router/service symbols and reports two unresolved references. |
| Configuration that Traefik discards | [`examples/dynamic/rejected.yml`](examples/dynamic/rejected.yml) | Flags an invalid duration, an empty middleware, and a TCP router that matches a domain without TLS. |
| Docker/Compose/Swarm labels | [`examples/compose/docker-compose.yml`](examples/compose/docker-compose.yml) | Completes and validates each `traefik.*` label segment, including middleware options. |
| Routers shared by Compose services | [`examples/compose/compose.blue-green.yml`](examples/compose/compose.blue-green.yml) | Accepts a router that two services define with the same labels, and flags one whose labels differ. |
| Traefik flags in a Compose `command` | [`examples/compose/compose.flags.yml`](examples/compose/compose.flags.yml) | Flags a misspelled certificate resolver option in a file without labels. |
| Security and references in a Compose `command` | [`examples/compose/compose.security.yml`](examples/compose/compose.security.yml) | Flags an open API, undefined entryPoint and resolver names, and a password hash whose `$` Compose would replace. |
| Traefik Kubernetes CRDs | [`examples/kubernetes/ingressroute.yml`](examples/kubernetes/ingressroute.yml) | Completes `Middleware` fields and validates them and those of `IngressRoute` in multi-document manifests. |
| Rejected `IngressRoute` fields and rules | [`examples/kubernetes/ingressroute-errors.yml`](examples/kubernetes/ingressroute-errors.yml) | Flags fields that Kubernetes rejects and rules that Traefik disables. |
| Kubernetes Gateway API | [`examples/gateway-api/gateway.yml`](examples/gateway-api/gateway.yml) | Provides schema completion and flags the missing TLS certificate reference. |
| Certificate checks and CertView | [`examples/certificates/routes.yml`](examples/certificates/routes.yml) | Shows certificate metadata, expiry/key diagnostics and the CertView CodeLens. |

See the [examples guide](examples/README.md) for adaptation notes. CI opens every documented example with the real extension and asserts its `# EXPECT:` diagnostics.

## Supported configuration

- Static `traefik.yml`, `traefik.yaml` and `traefik.toml` files. A `traefik.yml` that is really a Compose or Swarm stack (top-level `services` with an `image` or `build`) is validated as Compose, labels included.
- Dynamic file-provider YAML and TOML: HTTP, TCP and UDP routers, services, middlewares and TLS.
- Case-insensitive `traefik.*` Docker, Compose and Swarm labels inside Compose YAML.
- Static options given as flags (`--providers.docker=true`) in the `command` of a Compose or Swarm service that runs the `traefik` image, with or without labels. The image tag selects the 2.11 or 3.8 catalog; version 1, pre-release and custom tags are skipped.
- Traefik Kubernetes `IngressRoute`, `Middleware`, TCP and UDP CRDs, including Helm templates: outline, plus hover and validation of their fields from the official CRD schemas, and completion of `Middleware`/`MiddlewareTCP` fields.
- Kubernetes Gateway API v1/v1beta1 `GatewayClass`, `Gateway`, `HTTPRoute`, `GRPCRoute`, `TLSRoute`, `ReferenceGrant` and `BackendTLSPolicy` resources.
- Version-aware reference catalogs for Traefik 2.11 and 3.8, generated from pinned official documentation, including every HTTP and TCP middleware page of the v3 reference. A weekly CI job fails when upstream documents an option the catalog lacks.

The extension deliberately does not register a replacement YAML language. Ordinary YAML and Compose files without Traefik labels or a Traefik service with a `command` get no diagnostics, completion, hover or outline entries.

## Features

### Diagnostics

![Diagnostics](docs/images/diagnostics.png)

- Unknown keys, and keys that only exist in the other Traefik version, including middleware options such as a misspelled `basicAuth.userz` in YAML, TOML, labels and CRDs. In `IngressRoute`, `IngressRouteTCP` and `IngressRouteUDP` the capital letters count too, because Kubernetes rejects `entrypoints` and `tls.certresolver`.
- Unknown flags in the `command` of a Traefik service in Compose, such as `--certificatesresolvers.le.acme.tlschalenge`, which stop Traefik from starting, and flags that the major version of the image does not have. The options in those flags also feed the security and TLS lint, and define the entryPoints and certificate resolvers that routers can use. Flags are skipped when a `traefik.yml` or `traefik.toml` is mounted where Traefik loads it, because Traefik then ignores them.
- `basicAuth` password hashes in Compose labels with a `$` that Compose would read as a variable, which makes Traefik reject the login. A quick fix writes `$$`. Variables such as `${USERS}` are accepted.
- Router rules that Traefik rejects, in labels, YAML, TOML and the `match` of `IngressRoute` and `IngressRouteTCP`: single quotes or no quotes around a value, matchers without `&&` or `||`, a single `&`, v1 `Host:example.com` and wrong value counts. A quick fix replaces single quotes with backticks. Rules are read as v2 or v3 according to `ruleSyntax` (`syntax` in a CRD), `core.defaultRuleSyntax`, the Traefik image in the Compose file and `traefik.version`, and v2 forms such as ``Host(`a`, `b`)`` or named `HostRegexp` placeholders get a warning in v3.
- Values of the wrong type, such as `average: many`, `priority: high`, `period: 1 minute` or `frameDeny: yes`, and empty middlewares such as `headers: {}`. Because of a single one, Traefik discards the whole dynamic file, or every label of the container. Values with `${VARIABLES}` or `{{ templates }}` are accepted, and so are middlewares that work without options, such as `compress: {}`.
- TCP routers that match a domain with `HostSNI` but have no `tls`, which Traefik rejects; ``HostSNI(`*`)`` needs no TLS. It is an error in YAML and TOML. In Compose it is a warning, because another Compose file can add `tls`, and nothing is reported when one in the workspace does, or when the file uses `extends` or `label_file`.
- Undefined service, middleware, entryPoint and certificate-resolver references across the workspace (`api@internal` and other provider references are understood).
- Routers without a rule or service, and duplicate routers. Compose services may define the same router if its options and the service and middlewares it uses are the same, because Traefik merges them. If anything except the server port differs, or no label names a service, Traefik drops the router and it is reported.
- Conservative security lint: dashboard/API on the insecure entryPoint, dashboard routers without authentication, HTTP entryPoints without an HTTPS redirect.
- TLS lint: TLS 1.0/1.1, weak cipher suites and `insecureSkipVerify`.
- Gateway API workspace checks for missing Gateways/listeners, listener hostname intersection, missing Services/ports, cross-namespace references without a `ReferenceGrant`, filter configuration, terminating TLS listeners without certificates and duplicate route matches.

Every rule can be disabled independently in Settings.

If a diagnostic is wrong, **Report false positive** in its quick fixes opens a new GitHub issue in the browser. The issue form has the rule id, the extension version and the Traefik version filled in; the message, the file and its path are not included, and nothing is sent until you submit the form.

### Completion and hover

![Completion](docs/images/completion.png)

Context-aware completion for static options, routers, services, middlewares (every option of each HTTP and TCP middleware, such as `forwardAuth.maxResponseBodySize` or `retry.status`) and TLS, with hover links to the official Traefik reference of the selected version.

Gateway API manifests use a reproducible catalog generated from the official v1.7.0 CRDs (`npm run gateway:generate`) for schema-aware completion and hover.

![Hover](docs/images/hover.png)

### Docker, Compose and Swarm labels

![Label completion](docs/images/labels.png)

`traefik.*` labels are completed and validated segment by segment, in both list and map syntax. Custom labels such as `traefik.constraint-label`, which Traefik ignores and provider `constraints` can match, are accepted; misspelled ones such as `traefik.htpp` or `traefik.enabled` get a warning.

### Outline

![Outline](docs/images/outline.png)

Routers, services and middlewares appear in the Outline view and breadcrumbs.

### Certificate insights

![Certificate hover](docs/images/certificate-hover.png)

`certFile`/`keyFile` entries of the file provider show subject, issuer, validity, SANs and fingerprint on hover, with warnings for expired or expiring certificates and key mismatches.

With the free [CertView](https://marketplace.visualstudio.com/items?itemName=gmm.certview) extension installed, an **Open in CertView** CodeLens appears above the certificate.

![Open in CertView](docs/images/certview-lens.png)

![CertView](docs/images/certview.png)

## Other editors

The language server also runs outside VS Code as the `traefik-language-server` command, which speaks LSP over standard input and output. It requires Node.js 22 or newer.

```sh
npm install -g traefik-language-server
```

The server accepts the `traefik.*` [settings](#settings) below, except `traefik.certView.codeLens`, `traefik.ratingPrompt.enabled` and `traefik.trace.server`, which only apply to VS Code. Certificate checks and references between files need a workspace root, so open the editor inside the project.

### Neovim

Tested with Neovim 0.13.0. The configuration uses `vim.lsp.config`, available since 0.11. Add to `init.lua`:

```lua
vim.lsp.config('traefik', {
  cmd = { 'traefik-language-server', '--stdio' },
  filetypes = { 'yaml', 'yaml.docker-compose', 'helm', 'toml' },
  root_markers = { '.git' },
  settings = { traefik = { version = '3.8' } },
})
vim.lsp.enable('traefik')
```

### Helix

Tested with Helix 25.07.1. Add to `~/.config/helix/languages.toml`:

```toml
[language-server.traefik]
command = "traefik-language-server"
args = ["--stdio"]
config = { traefik = { version = "3.8" } }

[[language]]
name = "yaml"
language-servers = ["yaml-language-server", "ansible-language-server", "traefik"]

[[language]]
name = "docker-compose"
language-servers = ["docker-compose-langserver", "yaml-language-server", "traefik"]

[[language]]
name = "helm"
language-servers = ["helm_ls", "traefik"]

[[language]]
name = "toml"
language-servers = ["taplo", "tombi", "traefik"]
```

`language-servers` replaces the Helix default list, so the default servers are repeated. `hx --health yaml` shows whether the command was found.

### Zed

Zed cannot run this server from `settings.json` alone. It only starts language servers that are built in or [registered by an extension](https://zed.dev/docs/extensions/languages#language-servers), and there is no Zed extension for this server.

## Settings

<!-- settings:start -->
| Setting | Default | Description |
| --- | --- | --- |
| `traefik.version` | `"3.8"` | Traefik reference version used for validation and completion. |
| `traefik.validate.enable` | `true` | Enable Traefik diagnostics. |
| `traefik.completion.enable` | `true` | Enable context-aware Traefik completion. |
| `traefik.tls.lint.enable` | `true` | Check TLS options against conservative Mozilla-compatible guidance. |
| `traefik.security.lint.enable` | `true` | Report exposed dashboard/API and clearly unsafe HTTP/TLS configurations. |
| `traefik.certificates.diagnostics` | `true` | Inspect file-provider certificates for expiry and key mismatches. |
| `traefik.certificates.expiryWarningDays` | `30` | Days before certificate expiry that trigger a warning. |
| `traefik.certView.codeLens` | `true` | Show Open in CertView above file certificate entries. |
| `traefik.ratingPrompt.enabled` | `true` | Occasionally offer to rate the extension or star it on GitHub, at most twice and only after several days of use. |
| `traefik.trace.server` | `"off"` | Trace language-server messages for troubleshooting. |
<!-- settings:end -->

This table is generated from [`package.json`](package.json); `npm run docs:settings:check` prevents drift.

## FAQ and troubleshooting

### Why is an ordinary YAML file ignored?

The extension activates only when content is recognizably Traefik configuration. This avoids competing with the YAML extension on unrelated files. Use a conventional `traefik.yml`, Compose file with `traefik.*` labels or a Traefik service with a `command`, Traefik CRD, or Gateway API resource.

### Why does a reference look unresolved?

Open the folder that contains all related static, dynamic and deployment files, not a single file. Provider-qualified references such as `api@internal` are supported; remote providers that are not present locally cannot be indexed.

### Completion or diagnostics did not refresh

Run **Traefik: Restart Language Server**, confirm `traefik.validate.enable` and `traefik.completion.enable`, and check the selected `traefik.version`. For detailed logs temporarily set `traefik.trace.server` to `messages` or `verbose` and remove secrets before sharing output.

### Why is certificate metadata missing?

Certificate paths must resolve inside the open workspace. Confirm the PEM and key exist and enable `traefik.certificates.diagnostics`. Install [CertView](https://marketplace.visualstudio.com/items?itemName=gmm.certview) for the CodeLens hand-off.

### Which editors are supported?

VS Code 1.110.0+ is tested at the minimum and latest stable versions. Open VSX editors are supported through the same VSIX; report the exact editor/version with compatibility bugs. Neovim and Helix can use the [standalone language server](#other-editors). JetBrains users should install the [sibling plugin](https://plugins.jetbrains.com/plugin/37070-traefik-config-gmm-).

## Privacy and trust

Editing and validation do not execute Traefik, Docker or kubectl. Certificate inspection reads only files inside the workspace. Private key material is never shown or transmitted. No telemetry.

## Also for JetBrains IDEs

The same language server ships as [Traefik Config (GMM) for JetBrains IDEs](https://github.com/JuanTorchia/gmm-traefik-jetbrains).

## Development

```sh
npm install
npm run catalog:check
npm run lint
npm run compile
npm test
npm run build
xvfb-run -a npm run test:integration
npm run package
npm run package:check
npm run npm:check
```

The repository uses one root `node_modules` tree; the client and server are bundled for distribution. README screenshots come from `docs/demo` with `npm run demo:capture` and `npm run demo:gifs` (see [docs/release.md](docs/release.md)).

See [CONTRIBUTING](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), [Security Policy](SECURITY.md), [Support guide](SUPPORT.md), and [changelog](CHANGELOG.md). Questions belong in [GitHub Discussions](https://github.com/JuanTorchia/gmm-traefik-vscode/discussions).

## Support

If this extension saves you time, you can [sponsor the work on GitHub](https://github.com/sponsors/JuanTorchia) or [buy me a coffee](https://cafecito.app/juanchiar).

## License

[MIT](LICENSE)
