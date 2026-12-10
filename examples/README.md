# Examples

These commented configurations are intentionally small enough to study and realistic enough to adapt. Open this folder in VS Code, choose the matching Traefik version in Settings, and try completion inside each object.

| Scenario | File | What it demonstrates |
| --- | --- | --- |
| Static entry points and security lint | [`static/traefik.yml`](static/traefik.yml) | Entry points, API settings, certificate resolvers, hover, completion, and an expected insecure-dashboard diagnostic. |
| File-provider routing | [`dynamic/routes.yml`](dynamic/routes.yml) | Routers, services, middleware references, outline, navigation, and expected reference diagnostics. |
| Docker labels | [`compose/docker-compose.yml`](compose/docker-compose.yml) | List-form labels, segment completion, router rules, service ports, middleware options, and an expected unknown-option diagnostic. |
| Traefik CRD | [`kubernetes/ingressroute.yml`](kubernetes/ingressroute.yml) | Multi-document `Middleware` and `IngressRoute` resources, with completion and validation of middleware fields. |
| Gateway API | [`gateway-api/gateway.yml`](gateway-api/gateway.yml) | A TLS listener and the expected missing-certificate diagnostic. |
| Certificate inspection | [`certificates/routes.yml`](certificates/routes.yml) | `certFile`/`keyFile` hover, an expected safe key-mismatch diagnostic, and CertView CodeLens using local demo material. |

`# EXPECT:` comments are executable documentation. CI opens these files with the installed extension and asserts the listed diagnostic codes.
