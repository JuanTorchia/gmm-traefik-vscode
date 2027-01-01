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
  'http.services._name_.loadbalancer.servers._index_.url', 'http.services._name_.loadbalancer.servers._index_.weight',
  'http.services._name_.loadbalancer.servers._index_.preservepath',
  'http.services._name_.loadbalancer.server.port', 'http.services._name_.loadbalancer.server.scheme',
  'http.services._name_.loadbalancer.passhostheader', 'http.services._name_.loadbalancer.healthcheck.**',
  'http.services._name_.loadbalancer.sticky.**', 'http.services._name_.loadbalancer.responseforwarding.**',
  'http.services._name_.weighted.**', 'http.services._name_.mirroring.**', 'http.services._name_.failover.**',
  'http.middlewares', 'http.middlewares._name_', 'http.middlewares._name_.plugin', 'http.middlewares._name_.plugin.**',
  'tcp', 'tcp.routers', 'tcp.routers._name_', 'tcp.routers._name_.rule', 'tcp.routers._name_.entrypoints',
  'tcp.routers._name_.middlewares', 'tcp.routers._name_.service', 'tcp.routers._name_.priority', 'tcp.routers._name_.tls.**',
  'tcp.services', 'tcp.services._name_', 'tcp.services._name_.loadbalancer.**', 'tcp.services._name_.weighted.**',
  'tcp.middlewares', 'tcp.middlewares._name_',
  'udp', 'udp.routers', 'udp.routers._name_', 'udp.routers._name_.entrypoints', 'udp.routers._name_.service',
  'udp.services', 'udp.services._name_', 'udp.services._name_.loadbalancer.**', 'udp.services._name_.weighted.**',
  'tls', 'tls.certificates', 'tls.certificates._index_', 'tls.certificates._index_.certfile', 'tls.certificates._index_.keyfile',
  'tls.certificates._index_.stores', 'tls.options', 'tls.options._name_', 'tls.options._name_.minversion',
  'tls.options._name_.maxversion', 'tls.options._name_.ciphersuites', 'tls.options._name_.curves',
  'tls.options._name_.clientauth.**', 'tls.options._name_.snistrict', 'tls.options._name_.alpn',
  'tls.stores', 'tls.stores._name_.**',
], 'Traefik dynamic configuration option.');

// Traefik Hub middlewares are not in the OSS reference, so their options stay open-ended.
const HUB_MIDDLEWARES = ['apikey', 'distributedratelimit', 'hmac', 'jwt', 'ldap', 'oauth2clientcredentials',
  'oauth2tokenintrospection', 'oidc', 'opa', 'waf'];

const LABEL_ONLY = entries(['traefik.enable', 'traefik.docker.network', 'traefik.docker.lbswarm'], 'Traefik Docker/Swarm label.');

// Options that Traefik 2.0 to 2.10 accept and the 2.11 reference no longer has.
const EARLIER_V2_FLAGS = entries([
  'entrypoints._name_.enablehttp3', 'experimental.devplugin.gopath', 'experimental.devplugin.modulename',
  'experimental.hub', 'hub', 'hub.tls.ca', 'hub.tls.cert', 'hub.tls.insecure', 'hub.tls.key',
  'providers.consul.password', 'providers.consul.username', 'providers.etcd.namespace', 'providers.etcd.token',
  'providers.kubernetescrd.disablepasshostheaders', 'providers.kubernetesingress.disablepasshostheaders',
  'providers.redis.namespace', 'providers.redis.token', 'providers.zookeeper.namespace', 'providers.zookeeper.token',
  'providers.zookeeper.tls.ca', 'providers.zookeeper.tls.caoptional', 'providers.zookeeper.tls.cert',
  'providers.zookeeper.tls.insecureskipverify', 'providers.zookeeper.tls.key',
], 'Traefik static configuration option.');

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
  const common = [...COMMON_DYNAMIC, ...hubMiddlewareFallbacks()]
    .map((entry) => ({ ...entry, path: `${prefix}${entry.path}` }));
  // Generated entries go last so their official descriptions win over the generic ones.
  return deduplicate([...(kind === 'labels' ? LABEL_ONLY : []), ...common, ...generated]);
}

// A middleware documented by any version must not get a wildcard in the others: it would hide
// version mismatches and turn typos into "belongs to Traefik X" warnings.
function hubMiddlewareFallbacks(): CatalogEntry[] {
  const documented = Object.values(catalog.versions).flatMap((version) => version.dynamic);
  const paths = HUB_MIDDLEWARES.map((name) => `http.middlewares._name_.${name}`)
    .filter((path) => !documented.some((entry) => entry.path === path || entry.path.startsWith(`${path}.`)));
  return entries(paths.flatMap((path) => [path, `${path}.**`]), 'Traefik Hub middleware.');
}

const ROUTE_CRD_KINDS = new Set(['ingressroute', 'ingressroutetcp', 'ingressrouteudp']);
const CRD_KINDS = new Set(['middleware', 'middlewaretcp', ...ROUTE_CRD_KINDS]);

/** Catalog path of a CRD property, or undefined when the catalog does not describe that resource. */
export function crdCatalogPath(resourceKind: string | undefined, path: string[]): string[] | undefined {
  const kind = resourceKind?.toLowerCase();
  if (!kind || !CRD_KINDS.has(kind) || path[0] !== 'spec' || path.length < 2) return undefined;
  return [kind, ...normalizeCatalogPath(path)];
}

/** The official spelling of a known IngressRoute field written with other capitals, which Kubernetes rejects. */
export function misspelledRouteField(entry: CatalogEntry, field: string): string | undefined {
  const parts = entry.path.split('.');
  const name = parts.at(-1)!;
  if (!ROUTE_CRD_KINDS.has(parts[0]) || name === '_name_') return undefined;
  const official = keyCasing(name) ?? name;
  return official === field ? undefined : official;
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

/** Whether Traefik accepts a command-line flag, given without its leading dashes. */
export function isKnownFlag(version: ServerSettings['version'], name: string): boolean {
  const flags = version === '2.11' ? [...getEntries(version, 'static'), ...EARLIER_V2_FLAGS] : getEntries(version, 'static');
  const path = normalizeCatalogPath(splitLabelPath(name));
  // A variable that starts the name may hold several segments.
  if (hasComposeInterpolation(path[0])) return true;
  // Lists of plain values accept an index: --entryPoints.web.forwardedHeaders.trustedIPs[0].
  if (/^\d+$/.test(path.at(-1) ?? '')) path.pop();
  return isKnownPath(flags, path) || flags.some((entry) => path.length > entry.path.split('.').length
    && isFreeFormMap(entry, flags) && prefixMatches(entry.path.split('.'), path.slice(0, entry.path.split('.').length)));
}

/** Maps of plain values, whose keys may contain dots: --tracing.resourceAttributes.service.name. */
function isFreeFormMap(entry: CatalogEntry, all: CatalogEntry[]): boolean {
  return entry.path.endsWith('._name_') && !all.some((other) => other.path.startsWith(`${entry.path}.`));
}

const LABEL_SECTIONS = ['routers', 'services', 'middlewares'];
const LABEL_ROOTS = ['http', 'tcp', 'udp', 'tls', 'docker', 'swarm', 'enable'];
// Traefik fails on any unknown label that starts with these.
const DECODED_LABEL = /^(?:http|tcp|udp|enable)/;
const V1_LABELS = ['frontend', 'backend', 'protocol'];

/**
 * Whether a label that is not an option is one Traefik ignores on purpose, such as the
 * `traefik.constraint-label` of provider constraints, and not a typo or an option in the wrong place.
 */
export function isCustomLabel(version: ServerSettings['version'], [, root = '', section = '']: string[]): boolean {
  if (DECODED_LABEL.test(root) || [...LABEL_ROOTS, ...LABEL_SECTIONS].some((name) => isWithinOneEdit(name, root))) return false;
  if ([...LABEL_SECTIONS, ...V1_LABELS].includes(section) || V1_LABELS.includes(root)) return false;
  return !getEntries(version, 'labels').some((entry) => entry.path.split('.').includes(root))
    && !getEntries(version, 'static').some((entry) => entry.path.split('.')[0] === root);
}

/** Equal, or one letter added, missing, changed or swapped with the next. */
function isWithinOneEdit(left: string, right: string): boolean {
  let start = 0;
  while (start < left.length && left[start] === right[start]) start += 1;
  const [a, b] = [left.slice(start), right.slice(start)];
  return a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1)
    || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2));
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
