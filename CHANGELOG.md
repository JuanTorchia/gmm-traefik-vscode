# Changelog

## Unreleased

### Added

- Run the language server outside VS Code. The `traefik-language-server` npm package provides a `traefik-language-server --stdio` command with the Traefik and Gateway API catalogs included, and the README has setup for Neovim and Helix. The package uses the version of the extension.
- Validate the static options given as flags in the `command` of a Compose or Swarm service that runs Traefik, also in files without Traefik labels. Unknown flags such as `--certificatesresolvers.le.acme.tlschalenge` or `--providers.docker.exposedByDefaul`, which stop Traefik from starting, get a warning, and so do flags that the major version of the image does not have, such as `--providers.docker.swarmMode` with `traefik:v3.8`. The image tag selects the catalog, not `traefik.version`. Commands that Traefik does not read as flags are left alone: another `entrypoint`, a shell command, `--configFile`, and version 1, pre-release or custom image tags.

### Fixed

- Accept `name` and `namespace` in `providers.kubernetesGateway.gateways` in static configuration instead of reporting them as unknown keys.
- Language server: accept clients that have no `traefik` settings, that send only `rootUri` as the workspace, or that do not support registering for configuration changes.
- Stop claiming YAML that belongs to other tools. A file is dynamic configuration only when a Traefik section is a direct child of its root key (`http.routers`, `tcp.services`, `tls.options`, `tls.stores`...). A Home Assistant `configuration.yaml` or a Nuclei template with a top-level `http:` and an unrelated `options:` or `services:` elsewhere no longer gets unknown-key warnings. Quoted root keys (`"http":`) and flow mappings (`http: { routers: ... }`) are now recognized.
- Resolve YAML aliases and merge keys. A router with `<<: *base` inherits the fields of its anchor instead of reporting `<<` as an unknown key and a missing service or rule. Findings in inherited fields are reported at the alias.
- Stop reporting a missing rule on UDP routers, which have none in Traefik, and a missing service on parent routers in Traefik 3 multi-layer routing. A router counts as a parent when another HTTP router names it in `parentRefs`, in the same file or in another indexed dynamic file. Leaf and standalone routers without a service are still reported.
- Gateway API: stop reporting `gateway-hostname-not-covered` when a wildcard hostname matches more than one label. A listener with `*.example.com` accepts a route for `foo.test.example.com`, and two wildcards such as `*.example.com` and `*.test.example.com` intersect, as the Gateway API v1.7.1 spec defines.
- Gateway API: a listener that terminates TLS with `tls.options` and no `certificateRefs` now gets the warning `gateway-tls-options-only` instead of the error `gateway-tls-certificate-required`. The Gateway API CRD accepts it, but Traefik 3.8 and NGINX Gateway Fabric 2.9 reject the listener at runtime.

### Changed

- Document the public quality evidence and stable release policy: changes accumulate on `main`, releases are limited to Mondays and at most one per week, CI, CodeQL, and upstream catalog drift must pass, and only a disclosed CVE or critical crash may bypass the cadence. No pre-release channel is configured.
- New extension icon, part of the shared GMM icon set.

## [0.4.9] - 2026-12-21

- The extension no longer turns off in Restricted Mode. VS Code disabled it entirely in an untrusted workspace because it did not declare Workspace Trust support, so a repository opened without trusting it lost diagnostics, hovers and completion. The extension runs no programs and opens no connections, so it now declares full support for untrusted workspaces and works the same there.
- The manifest declares Workspace Trust support, and a test fails if the extension or its language server starts running programs or opening connections, so that support is reviewed again.

## [0.4.8] - 2026-12-20

- Mask Helm and Go template actions across lines: multi-line `{{- /* ... */}}` comments, actions split over several lines and braces inside template strings no longer produce false YAML syntax errors in Traefik CRD templates. Control actions (`if`, `with`, `range`, `end`, variable assignments) and `| nindent` blocks that end a line are treated as rendering nothing on that line.
- Validate a `traefik.yml` or `traefik.yaml` that is really a Docker Compose or Swarm stack (top-level `services` with an `image` or `build`) as Compose, checking its `traefik.*` labels instead of reporting every Compose key as an unknown static option. Such a file without Traefik labels gets no diagnostics.

## [0.4.7] - 2026-12-19

- Accept `traefik.http.services.<name>.loadBalancer.servers[n].weight`, as shown in the Traefik load balancing service reference, instead of reporting it as an unknown label. `servers[n].url` and `servers[n].preservePath` were already accepted; these are all the `servers` fields that reference lists.

## [0.4.6] - 2026-12-18

- Parse TOML configuration with a real TOML parser, fixing false positives on arrays of tables (`[[http.services.s.loadBalancer.servers]]` no longer reports `servers.url` as unknown), array values (`middlewares = ["h", "g"]` now checks each middleware), and multi-line arrays (no more "TOML property must contain =" on each line). The official Traefik v3.8 `file.toml` references now validate cleanly; TOML syntax errors are reported at their exact position.

## [0.4.5] - 2026-12-17

- Rename the listing to "Traefik Configuration: Linter for YAML, TOML, Docker Labels & CRDs" and rewrite its description and keywords so it is easier to find in the VS Code Marketplace and Open VSX. The extension ID `gmm.gmm-traefik-vscode` and its behavior are unchanged.

## [0.4.4] - 2026-12-17

- Report misspelled options of the Traefik 3 `tap`, `encodedCharacters` and `grpcWeb` middlewares as unknown instead of "belongs to Traefik 2.11", and warn when those middlewares are used while targeting Traefik 2.11, in YAML, TOML and Docker labels.

## [0.4.3] - 2026-12-16

- Parse Docker Compose labels containing `${VAR}` interpolation in keys and values, treating interpolated segments as wildcards while still flagging typos in static segments and truly undefined static references.
- Detect and validate Docker Swarm stack files (`docker-stack*.y(a)ml`, `stack*.y(a)ml`, `*.stack.y(a)ml`, `*.docker-stack.y(a)ml`) including `deploy.labels`, without claiming non-Compose YAML.
- Generate the Traefik 3.8 HTTP and TCP `serversTransports` catalog with completion, hover and unknown-key detection (including `peerCertSANs`), and warn when the deprecated `peerCertURI` option is used in Traefik 3.8.
- Detect Kubernetes Gateway API YAML manifests when `apiVersion` or `kind` carries inline YAML comments or quotes, without matching across document separators.

## [0.4.2] - 2026-12-14

- Report an error when both `providers.kubernetesGateway.gatewayClass` and `labelSelector` are non-empty in Traefik 3.8 YAML or TOML. Warn about a deprecated selector used alone and explain how to select a GatewayClass by name. Traefik 2.11 validation is unchanged.

## [0.4.1] - 2026-12-13

- Fix false "Unknown Traefik label" warnings on indexed router labels such as `traefik.http.routers.<name>.tls.domains[0].main` and `.sans`, and show their hover documentation.
- Fix false "belongs to Traefik 2.11" warnings on `entryPoints.<name>.http.tls.domains[].main`/`sans` and on `providers.plugin.<name>` settings in the Traefik 3 static configuration.
- Accept the Traefik 3.8 load balancer labels `strategy`, `server.preservepath`, `passiveHealthCheck.failureWindow` and `passiveHealthCheck.maxFailedAttempts`, plus the other labels listed in the official `docker-labels.yml` (`tls.stores`, TCP `proxyProtocol`, router `respondingTimeouts`).
- Generate the Traefik 3.8 catalog also from the official `docker-labels.yml` and static `file.yaml` references; the weekly drift check now validates the latest versions of those files.

## [0.4.0] - 2026-12-13

- Add the **Traefik Config (GMM): Star on GitHub / Report an Issue** command, which opens the repository, the issue tracker or Discussions.
- Occasionally offer to rate the extension or star it on GitHub: at most twice, never in the first session, only after Traefik files were validated on five different days over at least two weeks, with **Later** and **Don't ask again**. Ratings open the VS Code Marketplace in VS Code and Open VSX in other editors. Nothing is sent anywhere; disable it with `traefik.ratingPrompt.enabled`.
- Show a GitHub stars badge and the repository link at the top of the listing.

## [0.3.2] - 2026-12-13

- Resolve service and middleware references across file-provider dynamic configuration files in the workspace, not only open editors, so a `directory` layout (`routers.yml`, `services.yml`, `middlewares.yml`) no longer reports "is not defined in the workspace" when only `routers.yml` is open. The index reads YAML/TOML files up to 2 MiB, at most 4,000 files, skips `node_modules`, `.git` and build folders, and follows changes on disk.

## [0.3.1] - 2026-12-11

- Fix the README link to the JetBrains sibling plugin, which pointed to an unrelated Marketplace plugin.

## [0.3.0] - 2026-12-10

- Generate the Traefik 3.8 middleware catalog from the official HTTP and TCP middleware reference pages, so every option gets completion, hover and unknown-key validation in file-provider YAML/TOML and Docker labels (for example `basicAuth.userz` or `forwardAuth.adress`).
- Cover options added in Traefik 3.7 and 3.8, such as `forwardAuth.maxResponseBodySize`, `retry.status`, `buffering.disableRequestBuffer` and the `tap` middleware, and keep deprecated options such as `ipWhiteList` valid.
- Add completion, hover and validation for `Middleware` and `MiddlewareTCP` CRD fields, generated from the official CRD schemas.
- Complete keys with their documented casing (`maxResponseBodySize` instead of `maxresponsebodysize`).
- Validate Traefik 2.11 middleware options and labels against the 2.11 reference instead of accepting any option.

## [0.2.3] - 2026-12-09

- Add realistic, commented examples for static, dynamic, Compose, Traefik CRD, Gateway API and certificate workflows, opened and asserted by integration tests.
- Add multichannel installation, compatibility, generated settings, troubleshooting and feature-to-example guidance.
- Add structured issue forms, contribution guidance, a code of conduct and Discussions-based support.

## [0.2.2] - 2026-12-09

- Accept valid multi-document Kubernetes YAML and file-provider Go templates without syntax errors.
- Validate a pinned 126-file upstream Traefik corpus in CI, including static, dynamic, Compose, Kubernetes CRD and Gateway API configurations.
- Cover the minimum and latest supported VS Code releases and a generated configuration larger than 5,000 lines.

## [0.2.1] - 2026-12-07

- Harden Traefik CRD detection and metadata extraction against malformed or adversarial YAML.
- Escape certificate metadata safely in Markdown hovers.
- Strip HTML markup from generated catalog descriptions without reconstructing nested tags.

## [0.2.0] - 2026-12-06

- Add Gateway API v1/v1beta1 detection for `GatewayClass`, `Gateway`, `HTTPRoute`, `GRPCRoute`, `TLSRoute`, `ReferenceGrant` and `BackendTLSPolicy` in YAML and Helm-style manifests.
- Add schema-aware completion and hover from a reproducible official Gateway API v1.7.0 CRD catalog.
- Add workspace semantic diagnostics for Gateway/listener, hostname, Service/port, `ReferenceGrant`, filter, TLS certificate and duplicate-match problems.
- Validate the official Gateway API example manifests without semantic false positives.

## [0.1.0] - 2026-12-05

- Add Traefik 2.11 and 3.8 static, file-provider and Docker/Compose/Swarm label intelligence.
- Add completion, reference hover, diagnostics and router/service/middleware outline.
- Add rule syntax, reference, TLS and conservative security checks.
- Add certificate insights and CertView CodeLens for file-provider certificates.
- Add focused Kubernetes CRD support without taking over the YAML language.
- Open certificates in CertView with its `certview.openCertificate` command.
- Return completion edit ranges so clients filter on the key or label segment being typed (JetBrains IDEs showed no suggestions).
