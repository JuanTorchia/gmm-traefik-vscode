## Summary

Describe the Traefik behavior changed.

## Validation

- [ ] `npm audit --audit-level=low`
- [ ] `npm run catalog:check`
- [ ] `npm run gateway:check && npm run docs:settings:check`
- [ ] `npm run lint`
- [ ] `npm run compile`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `npm run package && npm run package:check`
- [ ] `xvfb-run -a npm run test:integration` (when editor behavior or examples change)

## Documentation and compatibility

- [ ] User-visible behavior, examples, screenshots, and CHANGELOG are updated where needed.
- [ ] Minimum VS Code 1.110.0 compatibility is preserved.

## Safety

- [ ] Ordinary non-Traefik YAML remains untouched.
- [ ] No credentials, usable private keys, production certificates, or production configuration are included.
- [ ] Diagnostics are version-aware and actionable.
