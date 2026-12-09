# Traefik configuration corpus

`traefik-upstream/` contains 126 YAML fixtures copied from the Traefik repository at
commit `43b27758c5ffc5fd92f50652fa1bcb7a4d97cf2b`. The files come from its sample
configuration, file-provider tests, Kubernetes CRD tests, integration Compose and
Gateway API stacks, and documentation examples. Traefik is licensed under the MIT
License; the upstream `LICENSE.md` is included beside the fixtures.

The corpus test parses every YAML document and passes every applicable static,
dynamic, Compose, and Kubernetes configuration through the analyzer and validator.
