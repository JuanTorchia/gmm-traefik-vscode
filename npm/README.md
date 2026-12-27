# traefik-language-server

Language server for Traefik 2.11 and 3.8 configuration. It provides diagnostics, completion, hover documentation and document symbols for:

- static configuration (`traefik.yml`, `traefik.yaml`, `traefik.toml`)
- file-provider routing in YAML and TOML
- `traefik.*` labels in Docker Compose and Swarm files, and the flags in the `command` of their Traefik services
- Traefik Kubernetes CRDs and Gateway API resources

Files that are not Traefik configuration get no diagnostics.

## Use

Requires Node.js 22 or newer.

```sh
npm install -g traefik-language-server
traefik-language-server --stdio
```

The editor starts the command and talks to it over standard input and output. See the [setup for Neovim, Helix and Zed](https://github.com/JuanTorchia/gmm-traefik-vscode#other-editors) and the [settings](https://github.com/JuanTorchia/gmm-traefik-vscode#settings).

The server does not run Traefik, Docker or kubectl, opens no network connections and sends no telemetry. It reads configuration and certificate files inside the workspace.

This is the server used by the [Traefik extension for VS Code](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-traefik-vscode). Report problems in the [issue tracker](https://github.com/JuanTorchia/gmm-traefik-vscode/issues).
