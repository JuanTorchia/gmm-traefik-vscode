# Changelog

## Unreleased

### Added

- Validate router rules with the grammar Traefik uses, in labels, YAML and TOML. `Host('a.com')`, `Host(a.com)`, matchers without an operator, a single `&` and v1 `Host:a.com` now get an error, and ``Host(`a.com`, `b.com`)`` gets a warning in v3. Traefik drops the router in all of these cases. The results match `traefik:v3.8.3` and `traefik:v2.11`.
- Quick fix that replaces the single quotes of a rule with backticks.
- Quick fix **Report false positive** on every diagnostic. It opens a new GitHub issue in the browser with the rule id, the extension version and the Traefik version already filled in, and nothing from the file. It is listed after the other quick fixes.
- Accept v2 rules when the router sets `ruleSyntax: v2`, a file in the workspace sets `core.defaultRuleSyntax: v2`, or the Compose file runs a Traefik 2 image.
- Apply the security and TLS lint to the flags in the `command` of a Compose service that runs Traefik: `--api.insecure=true`, `insecureSkipVerify` and an HTTP entryPoint without an HTTPS redirect now get the same diagnostics as in `traefik.yml`.
- Check the `entrypoints` and `tls.certresolver` of routers against the names those flags define. Nothing is reported when part of the configuration is unknown, such as a variable in a flag name or another Traefik service with a configuration file.
- Warn about a `basicAuth` password hash in Compose labels whose `$` is not doubled, with a quick fix. Compose replaces parts of the hash with empty variables and Traefik answers 401. Variables such as `${USERS}` and `$HASH` are accepted.
- Validate the `match` of each route in `IngressRoute` and `IngressRouteTCP` with the same rule checks and quick fix. Kubernetes accepts a rule such as ``Host(`a.com`) && PathPrefx(`/api`)``, but Traefik disables the router and answers 404. The `syntax` of the route selects v2 or v3.
- Warn about unknown fields in `IngressRoute`, `IngressRouteTCP` and `IngressRouteUDP`, from the official CRD schemas, and describe the known ones on hover. Kubernetes rejects `entrypoints`, `middleware` and `tls.certresolver`; the warning gives the right capital letters when only those differ.
- Report values of the wrong type in YAML, TOML and labels, such as `average: many`, `priority: high`, `period: 1 minute`, `attempts: "3x"` or `frameDeny: yes`, and empty middlewares such as `headers: {}` or `buffering: {}`. Because of a single one, Traefik discards the whole dynamic file, or every label of the container, and only its log says so. Values with `${VARIABLES}` or `{{ templates }}` are accepted. The results match `traefik:v3.8.3` and `traefik:v2.11`.
- Report a TCP router whose rule is ``HostSNI(`db.example.com`)`` without `tls`, which Traefik rejects. ``HostSNI(`*`)`` stays valid. It is an error in YAML and TOML, and a warning in Compose labels, where another Compose file can add `tls`.

### Fixed

- A router that several Compose services define with the same configuration, as in blue/green deployments, is no longer reported as defined more than once: Traefik merges it. The error stays when the router, or the service or middlewares it uses, differ, and when no label names its service, because then Traefik drops the router or disables it.
- Custom labels outside `traefik.http`, `tcp`, `udp` and `tls`, such as `traefik.constraint-label`, are no longer reported as unknown, and neither is `traefik.docker.lbswarm`. Misspelled labels (`traefik.htpp`, `traefik.enabled`), options in the wrong place (`traefik.routers`, `traefik.network`) and v1 labels (`traefik.frontend.rule`) still are.
- Dynamic sections (`http`, `tcp`, `udp` and `tls`) in a static file are no longer reported as unknown when `providers.file.filename` points to that same file, as in the cookiecutter-django template. They get the checks, completion and hover of dynamic configuration. Without that reference, or when `providers.file.directory` is also set, Traefik ignores them and the warning stays.
- An unknown field in a Traefik CRD is reported once, not again for each field below it.
- Resources of other API groups in a file with Traefik CRDs are not validated as Traefik resources.
- Flags in a Compose `command` are no longer reported when the service mounts a static configuration file such as `/etc/traefik/traefik.yml`, because Traefik then ignores them.
- Router rules: accept `HostHeader` in v2, report `PathRegexp` in v2 and capitalizations that Traefik does not accept such as `hostRegexp`, and stop reading text inside a quoted value as a matcher.

## [0.5.0] - 2026-12-28

### Added

- Validate the static options passed as flags in the `command` of a Compose or Swarm service that runs Traefik, including files without Traefik labels. Unknown flags such as `--certificatesresolvers.le.acme.tlschalenge`, which stop Traefik from starting, get a warning. So do flags that the major version of the image does not have, such as `--providers.docker.swarmMode` with `traefik:v3.8`. The image tag selects the Traefik version. Services with another `entrypoint`, a shell command or `--configFile`, and version 1, pre-release or custom image tags, are not checked.
- The language server can run in other editors as `traefik-language-server --stdio`. The README explains how to build and install it from a checkout, with setup for Neovim and Helix. It is not on npm yet.

### Fixed

**YAML and static configuration**

- Files from other tools are no longer taken for Traefik dynamic configuration. A Home Assistant `configuration.yaml` or a Nuclei template with a top-level `http:` no longer gets unknown-key warnings.
- Dynamic configuration with quoted root keys (`"http":`) or flow mappings (`http: { routers: ... }`) is now recognized.
- YAML aliases and merge keys are resolved. A router with `<<: *base` inherits the fields of its anchor instead of getting an unknown-key warning for `<<` and a missing service or rule.
- `name` and `namespace` in `providers.kubernetesGateway.gateways` are no longer reported as unknown.

**Routers**

- UDP routers are no longer reported for a missing rule, since Traefik has no UDP rules.
- Parent routers in Traefik 3 multi-layer routing are no longer reported for a missing service, including when the child router that names them in `parentRefs` is in another file.

**Gateway API**

- `gateway-hostname-not-covered` is no longer reported when a wildcard matches more than one label. A listener with `*.example.com` accepts a route for `foo.test.example.com`.
- A listener that terminates TLS with `tls.options` and no `certificateRefs` now gets the warning `gateway-tls-options-only` instead of the error `gateway-tls-certificate-required`. The CRD accepts it, but Traefik 3.8 rejects the listener at runtime.

### Changed

- New extension icon.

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
