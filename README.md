# Traefik Config (GMM)

Language intelligence for Traefik Proxy configuration in VS Code and Open VSX editors.

## Supported configuration

- Static `traefik.yml`, `traefik.yaml`, and `traefik.toml` files.
- Dynamic file-provider YAML and TOML: HTTP, TCP and UDP routers, services, middlewares and TLS.
- Case-insensitive `traefik.*` Docker, Compose and Swarm labels inside Compose YAML.
- Traefik Kubernetes `IngressRoute`, `Middleware`, TCP and UDP CRDs (focused validation and outline).
- Version-aware reference catalogs for Traefik 2.11 and 3.8, generated from pinned official documentation.

The extension deliberately does not register a replacement YAML language. Ordinary YAML and Compose files without Traefik labels receive no diagnostics, completion, hover, or outline entries.

## Features

- Context-aware completion and official-reference hover documentation.
- Unknown and wrong-version key diagnostics.
- Router rule syntax checks, including v2/v3 matcher differences.
- Undefined service, middleware, entryPoint and certificate-resolver references.
- Router/service/middleware outline and duplicate-router checks.
- Conservative dashboard/API, authentication, HTTP redirect, TLS protocol and cipher lint.
- File-certificate expiry/key-pair insights, hover details and optional CertView CodeLens.

Set `traefik.version` to `2.11` or `3.8`. All lint categories can be disabled independently in Settings.

## Privacy and trust

Editing and validation do not execute Traefik, Docker or kubectl. Certificate inspection reads only files inside the workspace. Private key material is never shown or transmitted.

## Development

```sh
npm install
npm run catalog:check
npm run lint
npm run compile
npm test
npm run build
npm run package
npm run package:check
```

The repository uses one root `node_modules` tree; the client and server are bundled for distribution.
