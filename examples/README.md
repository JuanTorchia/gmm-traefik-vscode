# Examples

These commented configurations are intentionally small enough to study and realistic enough to adapt. Open this folder in VS Code, choose the matching Traefik version in Settings, and try completion inside each object.

| Scenario | File | What it demonstrates |
| --- | --- | --- |
| Static entry points and security lint | [`static/traefik.yml`](static/traefik.yml) | Entry points, API settings, certificate resolvers, hover, completion, and an expected insecure-dashboard diagnostic. |
| Kubernetes Gateway provider (3.8) | [YAML](gateway-provider/traefik.yml) · [TOML](gateway-provider/traefik.toml) | Conflicting options in YAML and a deprecated selector in TOML. |
| File-provider routing | [`dynamic/routes.yml`](dynamic/routes.yml) | Routers, services, middleware references, outline, navigation, and expected reference diagnostics. |
| Router rule syntax | [`dynamic/rules.yml`](dynamic/rules.yml) | Rules that Traefik rejects, with a quick fix for single quotes, and a rule that is valid in v2 only. |
| Configuration that Traefik discards | [`dynamic/rejected.yml`](dynamic/rejected.yml) | An invalid duration and an empty middleware, which make Traefik discard the whole file, and a TCP router that matches a domain without TLS. |
| Docker labels | [`compose/docker-compose.yml`](compose/docker-compose.yml) | List-form labels, segment completion, router rules, service ports, middleware options, and an expected unknown-option diagnostic. |
| Router shared by Compose services | [`compose/compose.blue-green.yml`](compose/compose.blue-green.yml) | A router that two services define with the same labels, which Traefik merges, one whose labels differ, which Traefik drops, and a custom label. |
| Flags in a Compose `command` | [`compose/compose.flags.yml`](compose/compose.flags.yml) | A Traefik service without labels and an expected unknown-flag diagnostic. |
| Security in a Compose `command` | [`compose/compose.security.yml`](compose/compose.security.yml) | Insecure flags, router names that no flag defines, and a password hash with a quick fix for its `$`. |
| Traefik CRD | [`kubernetes/ingressroute.yml`](kubernetes/ingressroute.yml) | Multi-document `Middleware` and `IngressRoute` resources, with validation of their fields and completion of the middleware ones. |
| Traefik CRD errors | [`kubernetes/ingressroute-errors.yml`](kubernetes/ingressroute-errors.yml) | `IngressRoute` fields that Kubernetes rejects, and rules that it accepts but Traefik disables. |
| Gateway API | [`gateway-api/gateway.yml`](gateway-api/gateway.yml) | A TLS listener and the expected missing-certificate diagnostic. |
| Certificate inspection | [`certificates/routes.yml`](certificates/routes.yml) | `certFile`/`keyFile` hover, an expected safe key-mismatch diagnostic, and CertView CodeLens using local demo material. |

`# EXPECT:` comments are executable documentation. CI opens these files with the installed extension and asserts the listed diagnostic codes.

In Traefik 3.8, setting both `providers.kubernetesGateway.gatewayClass` and `labelSelector` to non-empty strings causes an error. A non-empty `labelSelector` alone still works with a warning. To [migrate](https://doc.traefik.io/traefik/v3.8/migrate/v3/#labelselector-option-deprecation), identify the GatewayClass you want, remove the selector and set `gatewayClass` to its name (for example, `prod`). A label expression such as `app=web` cannot be copied into the name field. Keep using `labelSelector` when targeting 2.11.
