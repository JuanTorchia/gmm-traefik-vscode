import generated from './data/catalog.json';
import { ServerSettings } from './model';

export interface CatalogEntry {
  path: string;
  description: string;
  source: string;
}

interface GeneratedCatalog {
  versions: Record<string, { static: CatalogEntry[]; dynamic: CatalogEntry[]; labels: CatalogEntry[] }>;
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
  'http.middlewares', 'http.middlewares._name_',
  ...['addprefix', 'apikey', 'basicauth', 'buffering', 'chain', 'circuitbreaker', 'compress', 'contenttype', 'digestauth',
    'distributedratelimit', 'encodedcharacters', 'errors', 'forwardauth', 'grpcweb', 'headers', 'hmac', 'inflightreq',
    'ipallowlist', 'ipwhitelist', 'jwt', 'ldap', 'oauth2clientcredentials', 'oauth2tokenintrospection', 'oidc', 'opa',
    'passtlsclientcert', 'plugin', 'ratelimit', 'redirectregex', 'redirectscheme', 'replacepath', 'replacepathregex',
    'retry', 'stripprefix', 'stripprefixregex', 'tap', 'waf'].flatMap((name) => [`http.middlewares._name_.${name}`, `http.middlewares._name_.${name}.**`]),
  'http.serverstransports', 'http.serverstransports._name_.**',
  'tcp', 'tcp.routers', 'tcp.routers._name_', 'tcp.routers._name_.rule', 'tcp.routers._name_.entrypoints',
  'tcp.routers._name_.middlewares', 'tcp.routers._name_.service', 'tcp.routers._name_.priority', 'tcp.routers._name_.tls.**',
  'tcp.services', 'tcp.services._name_', 'tcp.services._name_.loadbalancer.**', 'tcp.services._name_.weighted.**',
  'tcp.middlewares', 'tcp.middlewares._name_', 'tcp.middlewares._name_.inflightconn.**', 'tcp.middlewares._name_.ipallowlist.**',
  'tcp.serverstransports', 'tcp.serverstransports._name_.**',
  'udp', 'udp.routers', 'udp.routers._name_', 'udp.routers._name_.entrypoints', 'udp.routers._name_.service',
  'udp.services', 'udp.services._name_', 'udp.services._name_.loadbalancer.**', 'udp.services._name_.weighted.**',
  'tls', 'tls.certificates', 'tls.certificates._index_', 'tls.certificates._index_.certfile', 'tls.certificates._index_.keyfile',
  'tls.certificates._index_.stores', 'tls.options', 'tls.options._name_', 'tls.options._name_.minversion',
  'tls.options._name_.maxversion', 'tls.options._name_.ciphersuites', 'tls.options._name_.curves',
  'tls.options._name_.clientauth.**', 'tls.options._name_.snistrict', 'tls.options._name_.alpn',
  'tls.stores', 'tls.stores._name_.**',
], 'Traefik dynamic configuration option.');

const LABEL_ONLY = entries([
  'traefik.enable', 'traefik.docker.network',
  ...COMMON_DYNAMIC.map((entry) => `traefik.${entry.path}`),
], 'Traefik Docker/Swarm label.');

export function getEntries(version: ServerSettings['version'], kind: 'static' | 'dynamic' | 'labels'): CatalogEntry[] {
  const versionCatalog = catalog.versions[version] ?? catalog.versions['3.8'];
  if (kind === 'dynamic') return deduplicate([...versionCatalog.dynamic, ...COMMON_DYNAMIC]);
  if (kind === 'labels') return deduplicate([...versionCatalog.labels, ...LABEL_ONLY]);
  return versionCatalog.static;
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

export function normalizeCatalogPath(path: string[]): string[] {
  return path.map((part) => part.toLowerCase().replace(/\[\d+\]/g, '_index_'));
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
