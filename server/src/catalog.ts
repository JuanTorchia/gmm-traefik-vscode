import generated from './data/catalog.json';
import { ServerSettings } from './model';

export interface CatalogEntry {
  path: string;
  description: string;
  source: string;
}

export type CatalogKind = 'static' | 'dynamic' | 'labels' | 'crd';

interface GeneratedCatalog {
  versions: Record<string, Record<CatalogKind, CatalogEntry[]>>;
  casing: Record<string, string>;
}

const catalog = generated as GeneratedCatalog;

const COMMON_DYNAMIC: CatalogEntry[] = entries([
  'http', 'http.routers', 'http.routers._name_', 'http.routers._name_.rule', 'http.routers._name_.rulesyntax',
  'http.routers._name_.entrypoints', 'http.routers._name_.middlewares', 'http.routers._name_.service',
  'http.routers._name_.priority', 'http.routers._name_.tls', 'http.routers._name_.tls.certresolver',
  'http.routers._name_.tls.options', 'http.routers._name_.tls.domains', 'http.routers._name_.tls.domains._index_.main',
  'http.routers._name_.tls.domains._index_.sans', 'http.routers._name_.observability.**',
  'http.routers._name_.respondingtimeouts.**',
  'http.services', 'http.services._name_', 'http.services._name_.loadbalancer', 'http.services._name_.loadbalancer.servers',
  'http.services._name_.loadbalancer.servers._index_.url', 'http.services._name_.loadbalancer.servers._index_.preservepath',
  'http.services._name_.loadbalancer.server.port', 'http.services._name_.loadbalancer.server.scheme',
  'http.services._name_.loadbalancer.passhostheader', 'http.services._name_.loadbalancer.healthcheck.**',
  'http.services._name_.loadbalancer.sticky.**', 'http.services._name_.loadbalancer.responseforwarding.**',
  'http.services._name_.weighted.**', 'http.services._name_.mirroring.**', 'http.services._name_.failover.**',
  'http.middlewares', 'http.middlewares._name_', 'http.middlewares._name_.plugin', 'http.middlewares._name_.plugin.**',
  'http.serverstransports', 'http.serverstransports._name_.**',
  'tcp', 'tcp.routers', 'tcp.routers._name_', 'tcp.routers._name_.rule', 'tcp.routers._name_.entrypoints',
  'tcp.routers._name_.middlewares', 'tcp.routers._name_.service', 'tcp.routers._name_.priority', 'tcp.routers._name_.tls.**',
  'tcp.services', 'tcp.services._name_', 'tcp.services._name_.loadbalancer.**', 'tcp.services._name_.weighted.**',
  'tcp.middlewares', 'tcp.middlewares._name_',
  'tcp.serverstransports', 'tcp.serverstransports._name_.**',
  'udp', 'udp.routers', 'udp.routers._name_', 'udp.routers._name_.entrypoints', 'udp.routers._name_.service',
  'udp.services', 'udp.services._name_', 'udp.services._name_.loadbalancer.**', 'udp.services._name_.weighted.**',
  'tls', 'tls.certificates', 'tls.certificates._index_', 'tls.certificates._index_.certfile', 'tls.certificates._index_.keyfile',
  'tls.certificates._index_.stores', 'tls.options', 'tls.options._name_', 'tls.options._name_.minversion',
  'tls.options._name_.maxversion', 'tls.options._name_.ciphersuites', 'tls.options._name_.curves',
  'tls.options._name_.clientauth.**', 'tls.options._name_.snistrict', 'tls.options._name_.alpn',
  'tls.stores', 'tls.stores._name_.**',
], 'Traefik dynamic configuration option.');

// Middleware types the generated catalog may not cover for a version. Their options stay
// open-ended there; Traefik Hub middlewares are listed because they are not in the OSS reference.
const HTTP_MIDDLEWARES = ['addprefix', 'apikey', 'basicauth', 'buffering', 'chain', 'circuitbreaker', 'compress', 'contenttype',
  'digestauth', 'distributedratelimit', 'encodedcharacters', 'errors', 'forwardauth', 'grpcweb', 'headers', 'hmac', 'inflightreq',
  'ipallowlist', 'ipwhitelist', 'jwt', 'ldap', 'oauth2clientcredentials', 'oauth2tokenintrospection', 'oidc', 'opa',
  'passtlsclientcert', 'ratelimit', 'redirectregex', 'redirectscheme', 'replacepath', 'replacepathregex', 'retry', 'stripprefix',
  'stripprefixregex', 'tap', 'waf'];
const TCP_MIDDLEWARES = ['inflightconn', 'ipallowlist', 'ipwhitelist'];

const LABEL_ONLY = entries(['traefik.enable', 'traefik.docker.network'], 'Traefik Docker/Swarm label.');

const cache = new Map<string, CatalogEntry[]>();

export function getEntries(version: ServerSettings['version'], kind: CatalogKind): CatalogEntry[] {
  const key = `${version}:${kind}`;
  let result = cache.get(key);
  if (!result) {
    result = buildEntries(catalog.versions[version] ?? catalog.versions['3.8'], kind);
    cache.set(key, result);
  }
  return result;
}

function buildEntries(versionCatalog: Record<CatalogKind, CatalogEntry[]>, kind: CatalogKind): CatalogEntry[] {
  if (kind === 'static' || kind === 'crd') return versionCatalog[kind];
  const generated = versionCatalog[kind];
  const prefix = kind === 'labels' ? 'traefik.' : '';
  const common = [...COMMON_DYNAMIC, ...middlewareFallbacks(versionCatalog.dynamic)]
    .map((entry) => ({ ...entry, path: `${prefix}${entry.path}` }));
  // Generated entries go last so their official descriptions win over the generic ones.
  return deduplicate([...(kind === 'labels' ? LABEL_ONLY : []), ...common, ...generated]);
}

function middlewareFallbacks(generated: CatalogEntry[]): CatalogEntry[] {
  const paths = [
    ...HTTP_MIDDLEWARES.map((name) => `http.middlewares._name_.${name}`),
    ...TCP_MIDDLEWARES.map((name) => `tcp.middlewares._name_.${name}`),
  ].filter((path) => !generated.some((entry) => entry.path.startsWith(`${path}.`)));
  return entries(paths.flatMap((path) => [path, `${path}.**`]), 'Traefik middleware.');
}

const CRD_KINDS = new Set(['middleware', 'middlewaretcp']);

/** Catalog path of a CRD property, or undefined when the catalog does not describe that resource. */
export function crdCatalogPath(resourceKind: string | undefined, path: string[]): string[] | undefined {
  const kind = resourceKind?.toLowerCase();
  if (!kind || !CRD_KINDS.has(kind) || path[0] !== 'spec' || path.length < 2) return undefined;
  return [kind, ...normalizeCatalogPath(path)];
}

export function keyCasing(key: string): string | undefined {
  return catalog.casing[key];
}

export function findEntry(entriesToSearch: CatalogEntry[], actualPath: string[]): CatalogEntry | undefined {
  return entriesToSearch.find((entry) => matchPattern(entry.path.split('.'), actualPath));
}

export function isKnownPath(entriesToSearch: CatalogEntry[], actualPath: string[]): boolean {
  return findEntry(entriesToSearch, actualPath) !== undefined;
}

export function completionChildren(entriesToSearch: CatalogEntry[], parent: string[]): string[] {
  const result = new Set<string>();
  for (const entry of entriesToSearch) {
    const parts = entry.path.split('.');
    if (parts.length <= parent.length || !prefixMatches(parts, parent)) continue;
    const child = parts[parent.length];
    if (!['_name_', '_index_', '**'].includes(child)) result.add(child);
  }
  return [...result].sort();
}

const COMPOSE_INTERPOLATION = /(?:^|[^$])(?:\$\$)*\$(?:\{[^}\r\n]+\}|[A-Za-z_][A-Za-z0-9_]*)/;

export function hasComposeInterpolation(value: string): boolean {
  return COMPOSE_INTERPOLATION.test(value);
}

/** Splits a label key on dots while keeping `${VAR:-a.b}` expressions intact. */
export function splitLabelPath(key: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let braceDepth = 0;
  for (let index = 0; index < key.length; index += 1) {
    if (key[index] === '$' && key[index + 1] === '{') {
      braceDepth += 1;
      index += 1;
    } else if (key[index] === '}' && braceDepth > 0) {
      braceDepth -= 1;
    } else if (key[index] === '.' && braceDepth === 0) {
      parts.push(key.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(key.slice(start));
  return parts;
}

/** Splits label list indexes (`domains[0]`, `domains[${IDX}]`) into their own segment, as YAML sequences are. */
export function normalizeCatalogPath(path: string[]): string[] {
  return path.flatMap((part) => splitLabelPath(
    part.toLowerCase().replace(/\[(\d+|\$\{[^}\r\n]+\}|\$[a-z_][a-z0-9_]*)\]/g, '.$1'),
  ));
}

function prefixMatches(pattern: string[], actual: string[]): boolean {
  return actual.every((part, index) => segmentMatches(pattern[index], part));
}

function matchPattern(pattern: string[], actual: string[]): boolean {
  const glob = pattern.indexOf('**');
  if (glob >= 0) return actual.length >= glob && prefixMatches(pattern.slice(0, glob), actual.slice(0, glob));
  return pattern.length === actual.length && prefixMatches(pattern, actual);
}

function segmentMatches(pattern: string | undefined, actual: string): boolean {
  if (!pattern) return false;
  if (hasComposeInterpolation(actual)) return true;
  if (pattern === '_name_') return actual.length > 0;
  if (pattern === '_index_') return /^\d+$|^n$/i.test(actual);
  return pattern.toLowerCase() === actual.toLowerCase();
}

function entries(paths: string[], description: string): CatalogEntry[] {
  return paths.map((path) => ({ path, description, source: 'https://doc.traefik.io/traefik/reference/' }));
}

function deduplicate(input: CatalogEntry[]): CatalogEntry[] {
  const byPath = new Map<string, CatalogEntry>();
  input.forEach((entry) => byPath.set(entry.path.toLowerCase(), entry));
  return [...byPath.values()];
}
