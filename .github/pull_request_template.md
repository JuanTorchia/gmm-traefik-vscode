## Summary

Describe the Traefik behavior changed.

## Validation

- [ ] `npm audit --audit-level=low`
- [ ] `npm run catalog:check`
- [ ] `npm run lint`
- [ ] `npm run compile`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `npm run package && npm run package:check`

## Safety

- [ ] Ordinary non-Traefik YAML remains untouched.
- [ ] No credentials, private keys, certificates, or production configuration are included.
- [ ] Diagnostics are version-aware and actionable.
