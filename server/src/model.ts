import { Diagnostic, Range } from 'vscode-languageserver/node';

export type DocumentKind = 'static' | 'dynamic' | 'compose' | 'kubernetes' | 'none';

export interface Property {
  path: string[];
  displayPath: string[];
  value: unknown;
  valueText: string;
  keyRange: Range;
  valueRange: Range;
  line: number;
  /** Distinguishes independent configurations in a multi-document YAML stream. */
  yamlDocumentIndex?: number;
  /** Kind of the Traefik CRD in the YAML document holding this property. */
  resourceKind?: string;
  /** Reached through a YAML alias or merge key; its ranges point at the alias. */
  inherited?: boolean;
  /** valueText has placeholders where the source has template actions. */
  templated?: boolean;
  /** valueText may differ from the value Traefik reads. */
  partial?: boolean;
}

/** Whether a label holds the user list of a basicAuth middleware. */
export function isBasicAuthUsers({ path }: Property): boolean {
  return path.includes('basicauth') && /^users(?:\[\d+\])?$/.test(path.at(-1) ?? '');
}

export function propertyValues(property: Property | undefined): string[] {
  if (!property) return [];
  if (Array.isArray(property.value)) return property.value.map(String).flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
  return property.valueText.split(',').map((value) => value.trim()).filter(Boolean);
}

export interface TraefikResource {
  protocol: 'http' | 'tcp' | 'udp';
  type: 'routers' | 'services' | 'middlewares';
  name: string;
  range: Range;
  properties: Map<string, Property[]>;
  /** Several Compose services define this router with the same configuration, which Traefik merges. */
  replicated?: boolean;
}

/** Rule of a router, or of a route in an IngressRoute or IngressRouteTCP. */
export interface RouterRule {
  property: Property;
  protocol: TraefikResource['protocol'];
  /** Value of ruleSyntax, or of syntax in a CRD. */
  syntax?: string;
}

export function routerRules({ resources, properties }: AnalyzedDocument): RouterRule[] {
  const routers = resources.filter(({ type }) => type === 'routers').flatMap(({ protocol, properties: fields }): RouterRule[] => {
    const property = fields.get('rule')?.[0];
    return property ? [{ property, protocol, syntax: fields.get('rulesyntax')?.[0].valueText }] : [];
  });
  const routes = new Map<string, RouterRule>();
  const syntaxes = new Map<string, string>();
  for (const property of properties) {
    const [spec, section, index, field] = property.path;
    if (property.path.length !== 4 || spec !== 'spec' || section !== 'routes' || !/^IngressRoute(?:TCP)?$/i.test(property.resourceKind ?? '')) continue;
    const route = `${property.yamlDocumentIndex}.${index}`;
    if (field === 'match') routes.set(route, { property, protocol: /tcp$/i.test(property.resourceKind!) ? 'tcp' : 'http' });
    if (field === 'syntax') syntaxes.set(route, property.valueText);
  }
  return [...routers, ...Array.from(routes, ([route, rule]) => ({ ...rule, syntax: syntaxes.get(route) }))];
}

export interface CertificateReference {
  certFile: string;
  keyFile?: string;
  range: Range;
}

/** Static option given as a flag in the `command` of a Compose service that runs Traefik. */
export interface CommandFlag {
  name: string;
  range: Range;
  /** Catalogs of the Traefik versions the service image may run. */
  versions: ServerSettings['version'][];
}

export interface AnalyzedDocument {
  uri: string;
  fileName: string;
  text: string;
  kind: DocumentKind;
  /** The file provider reads this same file, so it holds static and dynamic options. */
  readsItself: boolean;
  properties: Property[];
  commandFlags: CommandFlag[];
  /** Static options of each Traefik service in a Compose file, read from its flags. */
  serviceOptions: Property[][];
  /** Catalogs of the Traefik services in a Compose file. */
  imageVersions: ServerSettings['version'][];
  /** Sets core.defaultRuleSyntax to v2 for every router of its Traefik. */
  defaultsToRuleSyntaxV2: boolean;
  resources: TraefikResource[];
  entryPoints: Set<string>;
  certificateResolvers: Set<string>;
  certificates: CertificateReference[];
  syntaxDiagnostics: Diagnostic[];
}

/** Whether a TCP router enables TLS. Traefik ignores a tls that is null or that has a value other than true. */
export function enablesTls({ properties }: TraefikResource): boolean {
  const tls = properties.get('tls')?.at(-1);
  if (!tls) return [...properties.keys()].some((field) => field.startsWith('tls.'));
  if (tls.value === null || tls.value === undefined) return false;
  return typeof tls.value === 'object' || Boolean(tls.templated || tls.partial) || tls.valueText.includes('$') || /^(?:true)?$/i.test(tls.valueText);
}

const DYNAMIC_ROOTS = new Set(['http', 'tcp', 'udp', 'tls']);

/** Kind of the options below a path, which depends on its section when the file is both static and dynamic. */
export function optionKind(document: AnalyzedDocument, path: readonly string[]): DocumentKind {
  if (!document.readsItself) return document.kind;
  return DYNAMIC_ROOTS.has(path[0]) ? 'dynamic' : 'static';
}

export interface WorkspaceDefinitions {
  entryPoints: Set<string>;
  certificateResolvers: Set<string>;
  services: Map<string, Set<string>>;
  middlewares: Map<string, Set<string>>;
  /** HTTP routers that other routers name in parentRefs (multi-layer routing). */
  parentRouters: Set<string>;
  /** TCP routers that some Compose file gives TLS, which another Compose file may complete. */
  composeTlsRouters: Set<string>;
  /** Some file in the workspace sets core.defaultRuleSyntax to v2. */
  defaultsToRuleSyntaxV2: boolean;
}

export interface ServerSettings {
  version: '2.11' | '3.8';
  validate: boolean;
  completion: boolean;
  tlsLint: boolean;
  securityLint: boolean;
  certificateDiagnostics: boolean;
  expiryWarningDays: number;
  certViewCodeLens: boolean;
}

export const DEFAULT_SETTINGS: ServerSettings = {
  version: '3.8',
  validate: true,
  completion: true,
  tlsLint: true,
  securityLint: true,
  certificateDiagnostics: true,
  expiryWarningDays: 30,
  certViewCodeLens: true,
};
