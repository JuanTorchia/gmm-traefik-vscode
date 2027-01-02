import { normalizeCatalogPath } from './catalog';
import { AnalyzedDocument, Property, ServerSettings } from './model';

export type OptionType = 'integer' | 'boolean' | 'duration' | 'group';

// From the structs in pkg/config/dynamic of Traefik 3.8 and 2.11. "a|b" stands for each of the names.
const OPTIONS: Record<OptionType, string[]> = {
  integer: [
    'http|tcp.routers._name_.priority',
    'http.services._name_.loadbalancer.healthcheck.port|status',
    'http.services._name_.loadbalancer.passivehealthcheck.maxfailedattempts',
    'http.services._name_.loadbalancer.server.weight',
    'http.services._name_.loadbalancer.servers._index_.weight',
    'http.services._name_.loadbalancer|weighted.sticky.cookie.maxage',
    'http.services._name_.weighted|highestrandomweight.services._index_.weight',
    'http.services._name_.mirroring.maxbodysize',
    'http.services._name_.mirroring.mirrors._index_.percent',
    'http.services._name_.failover.errors.maxrequestbodybytes',
    'http.middlewares._name_.ipwhitelist|ipallowlist.ipstrategy.depth|ipv6subnet',
    'http.middlewares._name_.ipallowlist.rejectstatuscode',
    'http.middlewares._name_.headers.accesscontrolmaxage|stsseconds',
    'http.middlewares._name_.errors.statusrewrites._name_',
    'http.middlewares._name_.ratelimit.average|burst',
    'http.middlewares._name_.ratelimit.redis.db|poolsize|minidleconns|maxactiveconns',
    'http.middlewares._name_.ratelimit|inflightreq.sourcecriterion.ipstrategy.depth|ipv6subnet',
    'http.middlewares._name_.inflightreq.amount',
    'http.middlewares._name_.forwardauth.maxresponsebodysize|maxbodysize',
    'http.middlewares._name_.buffering.maxrequestbodybytes|memrequestbodybytes|maxresponsebodybytes|memresponsebodybytes',
    'http.middlewares._name_.circuitbreaker.responsecode',
    'http.middlewares._name_.compress.minresponsebodybytes',
    'http.middlewares._name_.retry.attempts|maxrequestbodybytes',
    'http.middlewares._name_.tap.request|response.maxrecordbodysize',
    'http.serverstransports._name_.maxidleconnsperhost',
    'tcp.services._name_.loadbalancer.terminationdelay',
    'tcp.services._name_.loadbalancer.proxyprotocol.version',
    'tcp.services._name_.loadbalancer.healthcheck.port',
    'tcp|udp.services._name_.weighted.services._index_.weight',
    'tcp.middlewares._name_.inflightconn.amount',
    'tcp.serverstransports._name_.proxyprotocol.version',
  ],
  boolean: [
    'http.routers._name_.observability.accesslogs|metrics|tracing',
    'http.services._name_.loadbalancer.passhostheader',
    'http.services._name_.loadbalancer.healthcheck.followredirects',
    'http.services._name_.loadbalancer.server.preservepath',
    'http.services._name_.loadbalancer.servers._index_.preservepath',
    'http.services._name_.loadbalancer|weighted.sticky.cookie.secure|httponly',
    'http.services._name_.mirroring.mirrorbody|streambody',
    'http.middlewares._name_.stripprefix.forceslash',
    'http.middlewares._name_.headers.accesscontrolallowcredentials|addvaryheader|stsincludesubdomains|stspreload|forcestsheader',
    'http.middlewares._name_.headers.framedeny|contenttypenosniff|browserxssfilter|isdevelopment',
    'http.middlewares._name_.headers.sslredirect|ssltemporaryredirect|sslforcehost',
    'http.middlewares._name_.encodedcharacters.allowencodedslash|allowencodedbackslash|allowencodednullcharacter',
    'http.middlewares._name_.encodedcharacters.allowencodedsemicolon|allowencodedpercent|allowencodedquestionmark|allowencodedhash',
    'http.middlewares._name_.ratelimit|inflightreq.sourcecriterion.requesthost',
    'http.middlewares._name_.ratelimit.redis.tls.insecureskipverify',
    'http.middlewares._name_.redirectregex|redirectscheme.permanent',
    'http.middlewares._name_.basicauth|digestauth.removeheader',
    'http.middlewares._name_.forwardauth.tls.insecureskipverify|caoptional',
    'http.middlewares._name_.forwardauth.trustforwardheader|forwardbody|preservelocationheader|preserverequestmethod',
    'http.middlewares._name_.buffering.disablerequestbuffer|disableresponsebuffer',
    'http.middlewares._name_.passtlsclientcert.pem',
    'http.middlewares._name_.passtlsclientcert.info.notafter|notbefore|sans|serialnumber',
    'http.middlewares._name_.passtlsclientcert.info.subject|issuer.country|province|locality|organization|commonname|serialnumber|domaincomponent',
    'http.middlewares._name_.passtlsclientcert.info.subject.organizationalunit',
    'http.middlewares._name_.retry.disableretryonnetworkerror|retrynonidempotentmethod',
    'http.middlewares._name_.contenttype.autodetect',
    'http.middlewares._name_.tap.request|response.rejectonrecorderror|recordbody',
    'http.serverstransports._name_.insecureskipverify|disablehttp2',
    'tcp.routers._name_.tls.passthrough',
    'tcp.services._name_.loadbalancer.server.tls',
    'tcp.services._name_.loadbalancer.servers._index_.tls',
    'tcp.serverstransports._name_.tls.insecureskipverify',
    'tls.options._name_.snistrict|preferserverciphersuites|disablesessiontickets',
  ],
  duration: [
    'http.routers._name_.respondingtimeouts.readtimeout|writetimeout',
    'http|tcp.services._name_.loadbalancer.healthcheck.interval|unhealthyinterval|timeout',
    'http.services._name_.loadbalancer.passivehealthcheck.failurewindow',
    'http.services._name_.loadbalancer.responseforwarding.flushinterval',
    'http.middlewares._name_.ratelimit.period',
    'http.middlewares._name_.ratelimit.redis.readtimeout|writetimeout|dialtimeout',
    'http.middlewares._name_.circuitbreaker.checkperiod|fallbackduration|recoveryduration',
    'http.middlewares._name_.retry.initialinterval|timeout',
    'http.middlewares._name_.tap.request|response.timeout',
    'http.serverstransports._name_.forwardingtimeouts.dialtimeout|responseheadertimeout|idleconntimeout|readidletimeout',
    'http.serverstransports._name_.forwardingtimeouts.pingtimeout|readtimeout|writetimeout',
    'tcp.serverstransports._name_.dialkeepalive|dialtimeout|terminationdelay',
  ],
  // Objects that Traefik rejects without at least one option.
  group: [
    'http|tcp.middlewares',
    'http.middlewares._name_.addprefix|stripprefix|stripprefixregex|replacepath|replacepathregex|chain|plugin|grpcweb|contenttype',
    'http|tcp.middlewares._name_.ipwhitelist|ipallowlist',
    'http.middlewares._name_.redirectregex|redirectscheme|basicauth|digestauth|circuitbreaker|retry|encodedcharacters',
    'http.middlewares._name_.headers|errors|ratelimit|forwardauth|inflightreq|buffering|passtlsclientcert|tap',
    'http.middlewares._name_.headers.customrequestheaders|customresponseheaders|sslproxyheaders',
    'http.middlewares._name_.errors.statusrewrites',
    'http.middlewares._name_.ratelimit|inflightreq.sourcecriterion',
    'http.middlewares._name_.ratelimit|inflightreq.sourcecriterion.ipstrategy',
    'http.middlewares._name_.ratelimit.redis',
    'http.middlewares._name_.ratelimit.redis.tls',
    'http.middlewares._name_.forwardauth.tls',
    'http.middlewares._name_.passtlsclientcert.info',
    'http.middlewares._name_.passtlsclientcert.info.subject|issuer',
    'http.middlewares._name_.tap.request|response',
    'tcp.middlewares._name_.inflightconn',
  ],
};

/** Options that a version reads as text, or accepts when empty. */
const EXCEPTIONS: Record<ServerSettings['version'], RegExp> = {
  '2.11': /^http\.services\.[^]+\.loadbalancer\.(?:healthcheck\.(?:interval|timeout)|responseforwarding\.flushinterval)$/,
  '3.8': /^http\.middlewares\.[^]+\.contenttype$/,
};

interface OptionPattern {
  parts: string[];
  type: OptionType;
}

// Keyed by the last name of the path, to avoid trying every pattern.
const patterns = new Map<string, OptionPattern[]>();
for (const [type, paths] of Object.entries(OPTIONS) as Array<[OptionType, string[]]>) {
  for (const parts of paths.flatMap(expand)) {
    const key = parts.at(-1)!;
    patterns.set(key, [...patterns.get(key) ?? [], { parts, type }]);
  }
}

function expand(path: string): string[][] {
  return path.split('.').reduce<string[][]>((paths, part) => paths.flatMap((start) => part.split('|').map((name) => [...start, name])), [[]]);
}

// Traefik reads these sections from files only, and ignores their labels.
const FILE_ONLY = /^(?:tls|(?:http|tcp|udp)\.(?:serverstransports|services\.[^]+\.(?:weighted|mirroring|failover|highestrandomweight)))\./;

/** Path of a dynamic option or label in lower case, without the label prefix. */
export function dynamicPath(document: AnalyzedDocument, { path }: Property): string[] {
  return document.kind === 'compose' ? normalizeCatalogPath(path).slice(1) : path;
}

export function isFileOnly(path: readonly string[]): boolean {
  return FILE_ONLY.test(path.join('.'));
}

/** Type of a dynamic option that Traefik does not read as text or a list, from its path in lower case. */
export function optionType(path: readonly string[]): OptionType | undefined {
  return [...patterns.get(path.at(-1)!) ?? [], ...patterns.get('_name_')!].find(({ parts }) => parts.length === path.length
    && parts.every((part, index) => part === '_name_' || (part === '_index_' ? /^\d+$/.test(path[index]) : part === path[index])))?.type;
}

export function isOptionException(version: ServerSettings['version'], path: readonly string[]): boolean {
  return EXCEPTIONS[version].test(path.join('.'));
}

// YAML, which also writes the values of Compose labels, reads these as integers.
const YAML_INTEGER = /^[+-]?(?:0b[01_]+|0o[0-7_]+|0x[\da-f_]+|\d[\d_]*)$/i;
const BOOLEAN = /^(?:1|t|T|TRUE|true|True|0|f|F|FALSE|false|False)$/;
const DURATION = /^[+-]?(?:0|(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+)$/;

/** Whether Traefik can convert the value, following the strconv and time packages of Go. */
export function acceptsValue(type: Exclude<OptionType, 'group'>, value: unknown): boolean {
  if (value !== null && typeof value === 'object') return false;
  // Traefik writes the decimals of a number before it converts it.
  const text = typeof value === 'number' ? value.toFixed(6).replace(/\.0+$/, '') : String(value);
  if (type === 'boolean') return BOOLEAN.test(text);
  if (type === 'duration' && DURATION.test(text)) return true;
  return YAML_INTEGER.test(text) && !(Math.abs(Number(text)) > 2 ** 63);
}

/** Paths that have some option below them. Traefik ignores the keys whose value is null. */
export function parentPaths(document: AnalyzedDocument): Set<string> {
  const parents = new Set<string>();
  for (const property of document.properties) {
    if (property.value === null || property.value === undefined) continue;
    const path = dynamicPath(document, property);
    for (let length = 1; length < path.length; length += 1) parents.add(path.slice(0, length).join('.'));
  }
  return parents;
}
