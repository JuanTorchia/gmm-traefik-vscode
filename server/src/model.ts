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
  /** Kubernetes kind of the YAML document holding this property (CRD files only). */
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

export interface WorkspaceDefinitions {
  entryPoints: Set<string>;
  certificateResolvers: Set<string>;
  services: Map<string, Set<string>>;
  middlewares: Map<string, Set<string>>;
  /** HTTP routers that other routers name in parentRefs (multi-layer routing). */
  parentRouters: Set<string>;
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
