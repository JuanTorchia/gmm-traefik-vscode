import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver/node';
import { crdCatalogPath, findEntry, getEntries, hasComposeInterpolation, isCustomLabel, isKnownFlag, isKnownPath, misspelledRouteField, normalizeCatalogPath } from './catalog';
import { AnalyzedDocument, enablesTls, isBasicAuthUsers, optionKind, Property, propertyValues, RouterRule, routerRules, ServerSettings, TraefikResource, WorkspaceDefinitions } from './model';
import { certificateDiagnostics } from './certificates';
import { unescapedHashDollars } from './composeHash';
import { acceptsValue, dynamicPath, isFileOnly, isOptionException, OptionType, optionType, parentPaths } from './optionTypes';
import { invalidArguments, parseRule, RuleFinding, RuleSyntax, syntaxOf, unknownMatchers } from './rule';

const WEAK_CIPHER = /(?:RC4|3DES|DES-CBC|NULL|EXPORT|MD5)/i;

export function validateDocument(
  document: AnalyzedDocument,
  settings: ServerSettings,
  workspace: WorkspaceDefinitions,
  workspaceRoots: readonly string[],
): Diagnostic[] {
  if (document.kind === 'none') return [];
  const diagnostics = [...document.syntaxDiagnostics];
  if (!settings.validate) return diagnostics;
  diagnostics.push(...validateCatalog(document, settings));
  diagnostics.push(...validateCommandFlags(document));
  if ((document.kind === 'static' || document.readsItself) && settings.version === '3.8') {
    diagnostics.push(...validateGatewaySelection(document));
  }
  if ((document.kind === 'dynamic' || document.readsItself) && settings.version === '3.8') {
    diagnostics.push(...validateServersTransport(document));
  }
  diagnostics.push(...validateResources(document, settings, workspace));
  // After a syntax error, the values read may not be the written ones.
  if (document.syntaxDiagnostics.length === 0) diagnostics.push(...validateValues(document, settings), ...validateTcpTls(document, workspace));
  diagnostics.push(...routerRules(document).flatMap((rule) => validateRule(rule, ruleSyntaxes(document, rule, settings, workspace))));
  if (document.kind === 'compose') diagnostics.push(...validateHashEscaping(document));
  if (settings.tlsLint) diagnostics.push(...[document.properties, ...document.serviceOptions].flatMap(validateTls));
  if (settings.securityLint) diagnostics.push(...validateSecurity(document));
  if (settings.certificateDiagnostics) diagnostics.push(...certificateDiagnostics(document, workspaceRoots, settings.expiryWarningDays));
  return diagnostics;
}

function validateGatewaySelection(document: AnalyzedDocument): Diagnostic[] {
  const selectors = new Map<number, Property>();
  const classes = new Set<number>();
  for (const property of document.properties) {
    const [root, provider, option] = property.path;
    if (property.path.length !== 3 || root !== 'providers' || provider !== 'kubernetesgateway') continue;
    if (typeof property.value !== 'string' || property.value === '') continue;
    const index = property.yamlDocumentIndex ?? 0;
    if (option === 'labelselector') selectors.set(index, property);
    if (option === 'gatewayclass') classes.add(index);
  }
  return Array.from(selectors, ([index, selector]) => classes.has(index)
    ? issue(selector.keyRange, 'traefik-gateway-selector-conflict',
      'Kubernetes Gateway options gatewayClass and labelSelector are mutually exclusive. Remove one of them.', DiagnosticSeverity.Error)
    : issue(selector.keyRange, 'traefik-gateway-selector-deprecated',
      'Kubernetes Gateway labelSelector is deprecated in Traefik 3.8. Set gatewayClass to the GatewayClass name and remove labelSelector.'));
}

function validateServersTransport(document: AnalyzedDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const property of document.properties) {
    if (typeof property.value !== 'string' || property.value === '') continue;
    const [protocol, section, name, fourth, fifth] = property.path;
    const isHttpPeerCertUri = property.path.length === 4 && protocol === 'http' && section === 'serverstransports' && Boolean(name) && fourth === 'peercerturi';
    const isTcpPeerCertUri = property.path.length === 5 && protocol === 'tcp' && section === 'serverstransports' && Boolean(name) && fourth === 'tls' && fifth === 'peercerturi';
    if (isHttpPeerCertUri || isTcpPeerCertUri) {
      diagnostics.push(issue(
        property.keyRange,
        'traefik-peercerturi-deprecated',
        'peerCertURI is deprecated in Traefik 3.8. Use peerCertSANs instead.',
      ));
    }
  }
  return diagnostics;
}

function validateCatalog(document: AnalyzedDocument, settings: ServerSettings): Diagnostic[] {
  if (document.kind === 'kubernetes') return validateCrdCatalog(document, settings);
  const otherVersion = settings.version === '3.8' ? '2.11' : '3.8';
  const diagnostics: Diagnostic[] = [];
  for (const property of document.properties) {
    const option = optionKind(document, property.path);
    const kind = option === 'compose' ? 'labels' : option;
    if (kind !== 'static' && kind !== 'dynamic' && kind !== 'labels') continue;
    const normalized = normalizeCatalogPath(property.path);
    if (isKnownPath(getEntries(settings.version, kind), normalized)) continue;
    if (isStructuralName(normalized, kind)) continue;
    if (kind === 'labels' && isCustomLabel(settings.version, normalized)) continue;
    const wrongVersion = isKnownPath(getEntries(otherVersion, kind), normalized);
    diagnostics.push({
      range: property.keyRange,
      severity: DiagnosticSeverity.Warning,
      source: 'Traefik',
      code: wrongVersion ? 'traefik-wrong-version' : 'traefik-unknown-key',
      message: wrongVersion
        ? `“${property.displayPath.at(-1)}” belongs to Traefik ${otherVersion}, but validation targets ${settings.version}.`
        : `Unknown Traefik ${kind === 'labels' ? 'label' : 'key'} “${property.displayPath.join('.')}”.`,
    });
  }
  return diagnostics;
}

/** The image tag, not the version setting, tells which Traefik reads these flags. */
function validateCommandFlags(document: AnalyzedDocument): Diagnostic[] {
  return document.commandFlags.flatMap(({ name, range, versions }) => {
    if (versions.some((version) => isKnownFlag(version, name))) return [];
    const otherVersion = versions.includes('3.8') ? '2.11' : '3.8';
    return !versions.includes(otherVersion) && isKnownFlag(otherVersion, name)
      ? issue(range, 'traefik-wrong-version', `Flag “--${name}” belongs to Traefik ${otherVersion}, but the service image runs Traefik v${versions[0][0]}.`)
      : issue(range, 'traefik-unknown-key', `Unknown Traefik flag “--${name}”.`);
  });
}

function validateCrdCatalog(document: AnalyzedDocument, settings: ServerSettings): Diagnostic[] {
  const entries = getEntries(settings.version, 'crd');
  const diagnostics: Diagnostic[] = [];
  let unknown: Property | undefined;
  for (const property of document.properties) {
    const catalogPath = crdCatalogPath(property.resourceKind, property.path);
    // The fields below an unknown one come right after it, and are part of the same mistake.
    if (!catalogPath || (unknown && isBelow(property, unknown))) continue;
    const entry = findEntry(entries, catalogPath);
    const official = entry && misspelledRouteField(entry, property.displayPath.at(-1)!);
    if (entry && !official) continue;
    if (!entry) unknown = property;
    diagnostics.push({
      range: property.keyRange,
      severity: DiagnosticSeverity.Warning,
      source: 'Traefik',
      code: 'traefik-unknown-key',
      message: `Unknown ${property.resourceKind} field “${property.displayPath.join('.')}”.${official ? ` Use “${official}”.` : ''}`,
    });
  }
  return diagnostics;
}

function isBelow(property: Property, ancestor: Property): boolean {
  return property.yamlDocumentIndex === ancestor.yamlDocumentIndex && property.path.length > ancestor.path.length
    && ancestor.path.every((part, index) => part === property.path[index]);
}

function validateResources(document: AnalyzedDocument, settings: ServerSettings, workspace: WorkspaceDefinitions): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const resource of document.resources) {
    if (resource.type !== 'routers') continue;
    const rule = first(resource, 'rule');
    const service = first(resource, 'service');
    if (document.kind === 'dynamic' || document.readsItself) {
      if (!rule && resource.protocol !== 'udp') diagnostics.push(issue(resource.range, 'traefik-router-rule', `Router “${resource.name}” has no rule.`));
      if (!service && !isParentRouter(resource, settings, workspace)) diagnostics.push(issue(resource.range, 'traefik-router-service', `Router “${resource.name}” has no service.`));
    }
    if (!resource.replicated && (resource.properties.get('rule')?.length ?? 0) > 1) {
      diagnostics.push(issue(resource.range, 'traefik-duplicate-router', `Router “${resource.name}” is defined more than once.`, DiagnosticSeverity.Error));
    }
    const allowInterpolation = document.kind === 'compose';
    if (service) diagnostics.push(...validateReference(service, resource.protocol, workspace.services, 'service', allowInterpolation));
    for (const middleware of propertyValues(first(resource, 'middlewares'))) {
      diagnostics.push(...validateReferenceValue(middleware, first(resource, 'middlewares')!, resource.protocol, workspace.middlewares, 'middleware', allowInterpolation));
    }
    for (const entryPoint of propertyValues(first(resource, 'entrypoints'))) {
      if (allowInterpolation && hasComposeInterpolation(entryPoint)) continue;
      if (workspace.entryPoints.size > 0 && !workspace.entryPoints.has(entryPoint.toLowerCase())) {
        diagnostics.push(issue(first(resource, 'entrypoints')!.valueRange, 'traefik-undefined-entrypoint', `EntryPoint “${entryPoint}” is not defined in the workspace.`, DiagnosticSeverity.Information));
      }
    }
    const resolver = first(resource, 'tls.certresolver');
    if (resolver && !(allowInterpolation && hasComposeInterpolation(resolver.valueText)) && workspace.certificateResolvers.size > 0 && !workspace.certificateResolvers.has(resolver.valueText.toLowerCase())) {
      diagnostics.push(issue(resolver.valueRange, 'traefik-undefined-certresolver', `Certificate resolver “${resolver.valueText}” is not defined in the workspace.`, DiagnosticSeverity.Information));
    }
  }
  if (document.kind === 'kubernetes' && /\bkind:\s*IngressRoute\b/i.test(document.text) && !/\bmatch:\s*\S+/i.test(document.text)) {
    diagnostics.push(issue(document.resources[0]?.range ?? Range.create(0, 0, 0, 1), 'traefik-router-rule', 'IngressRoute has no route match expression.'));
  }
  return diagnostics;
}

const TYPE_NAMES: Record<Exclude<OptionType, 'group'>, string> = {
  integer: 'an integer',
  boolean: 'true or false',
  duration: 'a duration such as 30s or 1m30s',
};

/** Values that make Traefik discard the whole file, or every label of the container. */
function validateValues(document: AnalyzedDocument, settings: ServerSettings): Diagnostic[] {
  if (document.kind !== 'dynamic' && document.kind !== 'compose' && !document.readsItself) return [];
  const versions = [settings.version, ...document.imageVersions];
  const effect = document.kind === 'compose' ? 'Traefik ignores every label of this service' : 'Traefik discards the whole file';
  let parents: Set<string> | undefined;
  return document.properties.flatMap((property) => {
    // Traefik reads the first document of a YAML stream, and ignores null values.
    if (property.yamlDocumentIndex || property.value === null || property.value === undefined) return [];
    const path = dynamicPath(document, property);
    const type = optionType(path);
    if (!type || isRendered(document, property)) return [];
    if (versions.some((version) => isOptionException(version, path)) || (document.kind === 'compose' && isFileOnly(path))) return [];
    const name = property.displayPath.at(-1)!;
    if (type !== 'group') {
      return acceptsValue(type, property.value) ? [] : issue(property.valueRange, 'traefik-invalid-value',
        `“${name}” must be ${TYPE_NAMES[type]}, not “${property.valueText}”. ${effect}.`, DiagnosticSeverity.Error);
    }
    parents ??= parentPaths(document);
    return parents.has(path.join('.')) ? [] : issue(property.keyRange, 'traefik-empty-option',
      `“${name}” has no options. ${effect}. Add one or remove “${name}”.`, DiagnosticSeverity.Error);
  });
}

/** Whether a template or a variable writes part of the value. */
function isRendered(document: AnalyzedDocument, property: Property): boolean {
  if (property.templated || property.partial || hasComposeInterpolation(property.valueText)) return true;
  if (!document.text.includes('{{')) return false;
  const { start, end } = property.valueRange;
  return Boolean(property.inherited) || document.text.split(/\r?\n/).slice(start.line, end.line + 1).some((line) => line.includes('{{'));
}

// Actions that can render a tls option, unlike the ones that only choose or repeat the text around them.
const RENDERED_LINES = /^[ \t]*{{-?\s*(?!\/\*|(?:if|else|end|with|range|define|break|continue)\b|\$[\w.]*\s*:?=)/m;
const SHARED_LABELS = /^\s*(?:extends|label_file)\s*:/m;

/** TCP routers that match a domain without TLS, which Traefik rejects because only TLS carries the server name. */
function validateTcpTls(document: AnalyzedDocument, workspace: WorkspaceDefinitions): Diagnostic[] {
  const isCompose = document.kind === 'compose';
  const routers = document.resources.filter(({ protocol, type }) => protocol === 'tcp' && type === 'routers');
  if (routers.length === 0 || (isCompose ? SHARED_LABELS : RENDERED_LINES).test(document.text)) return [];
  // A variable in the name of a router with TLS can stand for any router.
  if (routers.some((router) => hasComposeInterpolation(router.name) && enablesTls(router))) return [];
  return routers.flatMap((router) => {
    const rule = first(router, 'rule');
    if (!rule || rule.templated || enablesTls(router) || (isCompose && workspace.composeTlsRouters.has(router.name.toLowerCase()))) return [];
    const { calls, bare, error } = parseRule(rule.valueText);
    if (error || isPartialRule(rule, bare)) return [];
    const [domain] = calls.filter(({ name, negated }) => name.toLowerCase() === 'hostsni' && !negated).flatMap(({ args }) => args);
    // A variable alone may hold the “*” that needs no TLS.
    if (!domain || ['', '*'].includes(domain.replace(/\$\{[^}]*\}|\$\w+/g, ''))) return [];
    return issue(rule.valueRange, 'traefik-tcp-tls-required',
      `Router “${router.name}” matches the domain “${domain}” without TLS, so Traefik rejects it. Add tls to the router, or use HostSNI(\`*\`) for connections without TLS.`,
      // Another Compose file outside the workspace can still add tls to these labels.
      isCompose ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error);
  });
}

function isParentRouter(resource: TraefikResource, settings: ServerSettings, workspace: WorkspaceDefinitions): boolean {
  return settings.version === '3.8' && resource.protocol === 'http' && workspace.parentRouters.has(resource.name.toLowerCase());
}

/** Syntaxes the Traefik that reads this router may use, the most likely first. */
function ruleSyntaxes(document: AnalyzedDocument, { syntax: own }: RouterRule, settings: ServerSettings, workspace: WorkspaceDefinitions): RuleSyntax[] {
  if (own === 'v2' || own === 'v3') return [own];
  const syntaxes = [settings.version, ...document.imageVersions].map(syntaxOf);
  if (workspace.defaultsToRuleSyntaxV2) syntaxes.push('v2');
  return [...new Set(syntaxes)];
}

function validateRule({ property, protocol }: RouterRule, syntaxes: RuleSyntax[]): Diagnostic[] {
  const rule = property.valueText;
  if (!rule.trim()) return [];
  const parsed = parseRule(rule);
  const findings = syntaxes.map((syntax): RuleFinding[] => {
    const unknown = unknownMatchers(parsed.matchers, protocol, syntax);
    if (isPartialRule(property, parsed.bare)) {
      return isBalanced(rule) ? unknown : [{ code: 'traefik-rule-syntax', message: 'Unbalanced Traefik rule expression.' }, ...unknown];
    }
    if (parsed.error) return [{ code: 'traefik-rule-syntax', message: parsed.error }, ...unknown];
    const invalid = [...unknown, ...invalidArguments(parsed.calls, protocol, syntax)];
    if (syntax === 'v3' && /HostRegexp\s*\(\s*[`"]\{[^}]+:[^}]+\}/i.test(rule)) {
      invalid.push({ code: 'traefik-rule-version', message: 'Named HostRegexp placeholders are v2 syntax; v3 expects a Go regular expression.' });
    }
    return invalid;
  });
  if (findings.some((list) => list.length === 0)) return [];
  return findings[0].map(({ code, message }) => issue(property.valueRange, code, message, code === 'traefik-rule-syntax' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning));
}

/** Variables and template actions outside a quoted value can stand for any part of the rule. */
function isPartialRule(property: Property, bare: readonly string[]): boolean {
  return Boolean(property.partial)
    || /\$\{[^}]*[`"'][^}]*\}/.test(property.valueText)
    || bare.some((name) => name.startsWith('$') || (property.templated && name.includes('temp')));
}

function isBalanced(rule: string): boolean {
  let depth = 0;
  let quote: string | undefined;
  for (const character of rule) {
    if ((character === '`' || character === '"') && quote === character) quote = undefined;
    else if ((character === '`' || character === '"') && !quote) quote = character;
    else if (!quote && character === '(') depth += 1;
    else if (!quote && character === ')') depth -= 1;
    if (depth < 0) break;
  }
  return depth === 0 && !quote;
}

function validateReference(
  property: Property,
  protocol: string,
  definitions: Map<string, Set<string>>,
  type: string,
  allowInterpolation: boolean,
): Diagnostic[] {
  return validateReferenceValue(property.valueText, property, protocol, definitions, type, allowInterpolation);
}

function validateReferenceValue(
  raw: string,
  property: Property,
  protocol: string,
  definitions: Map<string, Set<string>>,
  type: string,
  allowInterpolation: boolean,
): Diagnostic[] {
  const value = raw.trim();
  if (!value || value.includes('@') || ['noop@internal', 'api@internal', 'ping@internal'].includes(value.toLowerCase())) return [];
  if (allowInterpolation && hasComposeInterpolation(value)) return [];
  const known = definitions.get(protocol);
  if (known?.has(value.toLowerCase())) return [];
  return [issue(property.valueRange, `traefik-undefined-${type}`, `Referenced ${type} “${value}” is not defined in the workspace.`, DiagnosticSeverity.Information)];
}

function validateHashEscaping(document: AnalyzedDocument): Diagnostic[] {
  return document.properties
    .filter((property) => isBasicAuthUsers(property) && unescapedHashDollars(property.valueText).length > 0)
    .map((property) => issue(property.valueRange, 'traefik-unescaped-hash', 'Docker Compose reads “$” in this password hash as a variable, so Traefik rejects the login. Write each “$” as “$$”.'));
}

function validateTls(properties: readonly Property[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const property of properties) {
    const key = property.path.at(-1);
    if (key === 'minversion' && /VersionTLS1[01]/i.test(property.valueText)) {
      diagnostics.push(issue(property.valueRange, 'tls-weak-protocol', 'TLS 1.0 and 1.1 are obsolete; require TLS 1.2 or newer.'));
    }
    if (key === 'ciphersuites' && WEAK_CIPHER.test(property.valueText)) {
      diagnostics.push(issue(property.valueRange, 'tls-weak-cipher', 'Weak cipher suite in Traefik TLS options.'));
    }
    if (key === 'insecureskipverify' && truthy(property.value)) {
      diagnostics.push(issue(property.valueRange, 'tls-insecure-skip-verify', 'TLS certificate verification is disabled.'));
    }
  }
  return diagnostics;
}

function validateSecurity(document: AnalyzedDocument): Diagnostic[] {
  const labelsRedirect = document.kind === 'compose' && document.properties.some(redirectsToHttps);
  return [
    ...validateDashboardRouters(document),
    ...[document.properties, ...document.serviceOptions].flatMap((options) => validateStaticSecurity(options, labelsRedirect)),
  ];
}

/** Whether a label configures a redirect middleware, or uses one that another provider may define. */
function redirectsToHttps(label: Property): boolean {
  return label.path.some((part) => part === 'redirectscheme' || part === 'redirectregex')
    || (label.path.at(-1) === 'middlewares' && /redirect|https/i.test(label.valueText));
}

function validateStaticSecurity(options: readonly Property[], redirectedElsewhere: boolean): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const insecure = options.find((property) => property.path.join('.') === 'api.insecure');
  if (insecure && truthy(insecure.value)) {
    diagnostics.push(issue(insecure.valueRange, 'sec-dashboard-insecure', 'Traefik API/dashboard is exposed on the insecure internal entryPoint.', DiagnosticSeverity.Error));
  }
  const httpEntryPoints = options.filter((property) => property.path[0] === 'entrypoints' && property.path.at(-1) === 'address' && /:80(?:\/tcp)?$/.test(property.valueText));
  const hasHttps = options.some((property) => property.path[0] === 'entrypoints' && property.path.at(-1) === 'address' && /:443(?:\/tcp)?$/.test(property.valueText));
  const redirects = redirectedElsewhere || options.some((property) => property.path.includes('redirections') && property.path.at(-1) === 'to' && property.valueText.length > 0);
  if (hasHttps && !redirects) {
    for (const entryPoint of httpEntryPoints) diagnostics.push(issue(entryPoint.valueRange, 'sec-http-no-redirect', 'HTTP entryPoint has no configured HTTPS redirect.', DiagnosticSeverity.Information));
  }
  return diagnostics;
}

function validateDashboardRouters(document: AnalyzedDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const router of document.resources.filter((resource) => resource.type === 'routers' && resource.protocol === 'http')) {
    const service = first(router, 'service');
    if (service?.valueText.toLowerCase() !== 'api@internal') continue;
    const middlewareValues = propertyValues(first(router, 'middlewares')).join(',').toLowerCase();
    if (!/(?:auth|oidc|jwt|forward)/.test(middlewareValues)) {
      diagnostics.push(issue(router.range, 'sec-dashboard-no-auth', `Dashboard router “${router.name}” has no apparent authentication middleware.`));
    }
  }
  return diagnostics;
}

function first(resource: TraefikResource, field: string): Property | undefined {
  return resource.properties.get(field)?.[0];
}

function truthy(value: unknown): boolean {
  return value === true || String(value).toLowerCase() === 'true';
}

function issue(range: Range, code: string, message: string, severity: DiagnosticSeverity = DiagnosticSeverity.Warning): Diagnostic {
  return { range, severity, source: 'Traefik', code, message };
}

function isStructuralName(path: string[], kind: string): boolean {
  if (kind === 'static' && path.length === 2 && ['entrypoints', 'certificatesresolvers'].includes(path[0])) return true;
  if (kind === 'dynamic' && path.length === 3 && ['routers', 'services', 'middlewares', 'serverstransports'].includes(path[1])) return true;
  return false;
}
