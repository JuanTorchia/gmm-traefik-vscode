# Changelog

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
