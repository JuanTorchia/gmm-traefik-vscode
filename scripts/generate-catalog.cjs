const fs = require('node:fs');
const path = require('node:path');
const { parseDocument, isMap, isSeq, isPair, isScalar } = require('yaml');

const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(ROOT, 'server/src/data/catalog.json');
const CRD_SCHEMAS = {
  middleware: 'docs/content/reference/dynamic-configuration/traefik.io_middlewares.yaml',
  middlewaretcp: 'docs/content/reference/dynamic-configuration/traefik.io_middlewaretcps.yaml',
};
const ROUTE_CRD_SCHEMAS = {
  ingressroute: 'docs/content/reference/dynamic-configuration/traefik.io_ingressroutes.yaml',
  ingressroutetcp: 'docs/content/reference/dynamic-configuration/traefik.io_ingressroutetcps.yaml',
  ingressrouteudp: 'docs/content/reference/dynamic-configuration/traefik.io_ingressrouteudps.yaml',
};
const CRD_SOURCE = 'https://doc.traefik.io/traefik/reference/routing-configuration/kubernetes/crd/';
const versions = {
  '2.11': {
    tag: 'v2.11',
    staticYaml: 'docs/content/reference/static-configuration/file.yaml',
    dynamicYaml: 'docs/content/reference/dynamic-configuration/file.yaml',
    labelDocs: ['docs/content/providers/docker.md', 'docs/content/routing/providers/docker.md'],
    crdSchemas: CRD_SCHEMAS,
  },
  '3.8': {
    tag: 'v3.8',
    staticDocs: ['docs/content/reference/install-configuration/configuration-options.md'],
    // The option tables omit list item fields (entryPoints.<name>.http.tls.domains[].main), the reference file has them.
    staticYaml: 'docs/content/reference/static-configuration/file.yaml',
    dynamicDocs: [
      'docs/content/reference/routing-configuration/other-providers/file.md',
      'docs/content/reference/routing-configuration/http/routing/router.md',
      'docs/content/reference/routing-configuration/http/load-balancing/service.md',
      'docs/content/reference/routing-configuration/http/tls/tls-certificates.md',
      'docs/content/reference/routing-configuration/http/tls/tls-options.md',
      'docs/content/reference/routing-configuration/tcp/routing/router.md',
      'docs/content/reference/routing-configuration/tcp/service.md',
      'docs/content/reference/routing-configuration/udp/routing/router.md',
      'docs/content/reference/routing-configuration/udp/service.md',
    ],
    labelDocs: ['docs/content/reference/routing-configuration/other-providers/docker.md', 'docs/content/reference/routing-configuration/other-providers/swarm.md'],
    labelList: 'docs/content/reference/dynamic-configuration/docker-labels.yml',
    serversTransportDocs: [
      { protocol: 'http', doc: 'docs/content/reference/routing-configuration/http/load-balancing/serverstransport.md' },
      { protocol: 'tcp', doc: 'docs/content/reference/routing-configuration/tcp/serverstransport.md' },
    ],
    // Supplements object-form certificates (certFile/keyFile) and deprecated peerCertURI omitted from the option tables.
    dynamicRefYaml: 'docs/content/reference/dynamic-configuration/file.yaml',
    middlewareNav: 'docs/mkdocs.yml',
    crdSchemas: CRD_SCHEMAS,
  },
};

async function main() {
  const result = { generatedFrom: 'Official Traefik reference documentation', versions: {}, casing: {} };
  const casing = new Map();
  for (const [version, source] of Object.entries(versions)) {
    const schemas = await fetchCrdSchemas(source.tag, source.crdSchemas);
    const routeSchemas = await fetchCrdSchemas(source.tag, ROUTE_CRD_SCHEMAS);
    const middlewares = source.middlewareNav ? await fetchMiddlewarePages(source.tag, source.middlewareNav) : [];
    // Tables go first so their descriptions win over the reference file's generic ones.
    const staticEntries = dedupe([
      ...(source.staticDocs ? extractTables(await fetchMany(source.tag, source.staticDocs), 'static') : []),
      ...(source.staticYaml ? flattenYaml(await fetchRaw(source.tag, source.staticYaml), 'static', source.staticYaml) : []),
    ]);
    const dynamicEntries = source.dynamicYaml
      ? flattenYaml(await fetchRaw(source.tag, source.dynamicYaml), 'dynamic', source.dynamicYaml)
      : extractTables(await fetchMany(source.tag, source.dynamicDocs), 'dynamic');
    const serversTransportEntries = source.serversTransportDocs
      ? await fetchServersTransportEntries(source.tag, source.serversTransportDocs, source.dynamicRefYaml, casing)
      : [];
    const labels = dedupe([
      ...extractTables(await fetchMany(source.tag, source.labelDocs), 'labels'),
      ...(source.labelList ? extractLabelList(await fetchRaw(source.tag, source.labelList), source.labelList) : []),
    ]);
    const documented = normalizeMapFields(
      dedupe([...middlewares.flatMap((page) => extractMiddlewareOptions(page, casing)), ...dynamicEntries.filter(isMiddlewareOption)]),
      schemas,
    );
    const middlewareEntries = dedupe([...documented, ...schemaOnlyOptions(documented, schemas)]);
    const dynamic = dedupe([
      ...dynamicEntries.filter((entry) => !isMiddlewareOption(entry)),
      ...serversTransportEntries,
      ...middlewareEntries,
    ]);
    result.versions[version] = {
      static: addParents(staticEntries),
      dynamic: addParents(dynamic),
      labels: addParents(dedupe([
        ...labels.filter((entry) => entry.path.startsWith('traefik.')),
        ...middlewareEntries.map((entry) => ({ ...entry, path: `traefik.${entry.path}` })),
      ])),
      crd: addParents(Object.entries({ ...schemas, ...routeSchemas }).flatMap(([kind, schema]) => crdEntries(kind, schema, casing))),
    };
  }
  result.casing = Object.fromEntries([...casing].sort(([a], [b]) => a.localeCompare(b)));
  const rendered = `${JSON.stringify(result, null, 2)}\n`;
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(TARGET) || fs.readFileSync(TARGET, 'utf8') !== rendered) {
      console.error('Catalog is stale. Run npm run catalog:generate.');
      process.exitCode = 1;
    }
    return;
  }
  fs.mkdirSync(path.dirname(TARGET), { recursive: true });
  fs.writeFileSync(TARGET, rendered);
  console.log(`Wrote ${path.relative(ROOT, TARGET)}`);
}

async function fetchMany(tag, docs) {
  return Promise.all(docs.map(async (doc) => ({ doc, text: await fetchRaw(tag, doc) })));
}

async function fetchRaw(tag, doc) {
  const url = `https://raw.githubusercontent.com/traefik/traefik/${tag}/${doc}`;
  const response = await fetch(url, { headers: { 'user-agent': 'gmm-traefik-catalog-generator' } });
  if (!response.ok) throw new Error(`${response.status} fetching ${url}`);
  return response.text();
}

async function fetchMiddlewarePages(tag, nav) {
  const pages = [...(await fetchRaw(tag, nav)).matchAll(/^.*'(reference\/routing-configuration\/(http|tcp)\/middlewares\/([a-z0-9-]+)\.md)'.*$/gm)]
    // Traefik Hub middlewares are configured through the plugin section, which stays open-ended.
    .filter((match) => match[3] !== 'overview' && !/traefik-hub/i.test(match[0]))
    .map((match) => ({ doc: `docs/content/${match[1]}`, protocol: match[2] }));
  const unique = [...new Map(pages.map((page) => [page.doc, page])).values()];
  return Promise.all(unique.map(async (page) => ({ ...page, text: await fetchRaw(tag, page.doc) })));
}

async function fetchCrdSchemas(tag, schemas) {
  const result = {};
  for (const [kind, doc] of Object.entries(schemas)) {
    const definition = parseDocument(await fetchRaw(tag, doc)).toJS();
    result[kind] = definition.spec.versions[0].schema.openAPIV3Schema.properties.spec;
  }
  return result;
}

async function fetchServersTransportEntries(tag, docs, refYaml, casing) {
  const pages = await Promise.all(docs.map(async (item) => ({ ...item, text: await fetchRaw(tag, item.doc) })));
  const documented = pages.flatMap((page) => extractServersTransportOptions(page, casing));
  const refEntries = refYaml
    ? flattenYaml(await fetchRaw(tag, refYaml), 'dynamic', refYaml, casing)
      .filter((entry) => /^(?:http|tcp)\.serverstransports\._name_(?:\.|$)/.test(entry.path))
    : [];
  return dedupe([...documented, ...refEntries]);
}

function extractServersTransportOptions({ protocol, doc, text }, casing) {
  const prefix = `${protocol}.serverstransports._name_`;
  const source = sourceUrl(doc);
  const entries = [{ path: prefix, description: firstParagraph(text), source }];
  let inOptions = false;
  let header;
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      inOptions = /^## Configuration Options/i.test(line);
      continue;
    }
    if (!line.startsWith('|')) {
      header = undefined;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (!header) {
      header = cells[0];
      continue;
    }
    if (!inOptions || header !== 'Field' || /^:?-+:?$/.test(cells[0])) continue;
    const rawField = stripHtmlTags(cells[0]).replace(/`/g, '').replace(/\s+/g, '').replace(/^serverstransport\./i, '');
    if (!rawField) continue;
    const parts = rawField.replace(/\[\]/g, '._index_').split('.').filter(Boolean);
    if (!parts.length || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) continue;
    parts.filter((part) => part !== '_index_').forEach((part) => remember(casing, part));
    entries.push({
      path: `${prefix}.${parts.join('.')}`.toLowerCase(),
      description: stripMarkup(cells[1]) || 'Traefik serversTransport option.',
      source,
    });
  }
  return entries;
}

function extractMiddlewareOptions({ doc, protocol, text }, casing) {
  const key = middlewareKey(text, protocol, doc);
  if (!key) throw new Error(`No middleware example found in ${doc}`);
  remember(casing, key);
  const prefix = `${protocol}.middlewares._name_.${key.toLowerCase()}`;
  const source = sourceUrl(doc);
  const entries = [{ path: prefix, description: firstParagraph(text), source }];
  const fields = new Set();
  let inOptions = false;
  let subsection;
  let header;
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      inOptions = /^## Configuration Options/i.test(line);
      subsection = undefined;
      continue;
    }
    if (/^### /.test(line)) {
      subsection = line.replace(/^###\s+/, '').replace(/`/g, '').trim();
      continue;
    }
    if (!line.startsWith('|')) {
      header = undefined;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (!header) {
      header = cells[0];
      continue;
    }
    if (!inOptions || header !== 'Field' || /^:?-+:?$/.test(cells[0])) continue;
    const field = /`([A-Za-z][A-Za-z0-9.]*)`/.exec(cells[0])?.[1];
    if (!field) continue;
    const parent = subsection && fields.has(subsection.toLowerCase()) ? `${subsection}.` : '';
    if (!parent) fields.add(field.toLowerCase());
    `${parent}${field}`.split('.').forEach((part) => remember(casing, part));
    entries.push({ path: `${prefix}.${parent}${field}`.toLowerCase(), description: stripMarkup(cells[1]) || 'Traefik middleware option.', source });
  }
  return entries;
}

function middlewareKey(text, protocol, doc) {
  const page = path.basename(doc, '.md').replace(/-/g, '');
  const keys = [];
  for (const block of text.matchAll(/```ya?ml[^\n]*\n([\s\S]*?)```/g)) {
    const parsed = parseDocument(block[1]);
    if (parsed.errors.length) continue;
    const middlewares = parsed.toJS()?.[protocol]?.middlewares;
    keys.push(...Object.values(middlewares ?? {}).flatMap((definition) => Object.keys(definition ?? {})));
  }
  return keys.find((key) => key.toLowerCase() === page) ?? keys[0];
}

function firstParagraph(text) {
  const body = text.replace(/^---[\s\S]*?---\s*/, '');
  return stripMarkup(body.split(/\n\s*\n/).find((paragraph) => paragraph.trim() && !paragraph.trim().startsWith('#')) ?? '') || 'Traefik middleware.';
}

function isMiddlewareOption(entry) {
  return /^(?:http|tcp)\.middlewares\._name_\.[^.]+/.test(entry.path);
}

// The CRD schemas are generated from the same Go structs as the file provider, so they tell
// which options are free-form maps (custom headers, status rewrites) and which are plugin bags.
function normalizeMapFields(entries, schemas) {
  const openPaths = [];
  for (const [kind, schema] of Object.entries(schemas)) {
    const protocol = kind === 'middlewaretcp' ? 'tcp' : 'http';
    for (const [path, node] of schemaNodes(schema, [])) {
      if (node.additionalProperties || node['x-kubernetes-preserve-unknown-fields']) openPaths.push(`${protocol}.middlewares._name_.${path.join('.')}`.toLowerCase());
    }
  }
  return dedupe(entries.map((entry) => {
    const open = openPaths.find((path) => entry.path.startsWith(`${path}.`));
    if (!open) return entry;
    const rest = entry.path.slice(open.length + 1).split('.');
    return { ...entry, path: `${open}.${rest.length === 1 ? '_name_' : `_name_.${rest.slice(1).join('.')}`}` };
  }).flatMap((entry) => (openPaths.includes(entry.path) ? [entry, { ...entry, path: `${entry.path}._name_` }] : [entry])));
}

// Deprecated options (sslRedirect, ipWhiteList, ...) are still accepted but no longer documented.
// Keep them from the CRD schema, except Kubernetes-only fields: secret references and the
// object forms of options that the file provider takes as plain strings.
function schemaOnlyOptions(documented, schemas) {
  const known = new Set(documented.map((entry) => entry.path));
  const leaves = new Set(documented.filter((entry) => entry.path.split('.').length > 4 && !documented.some((other) => other.path.startsWith(`${entry.path}.`))).map((entry) => entry.path));
  const result = [];
  for (const [kind, schema] of Object.entries(schemas)) {
    const protocol = kind === 'middlewaretcp' ? 'tcp' : 'http';
    for (const entry of crdEntries(kind, schema, new Map())) {
      const relative = entry.path.split('.').slice(2);
      if (!relative.length || relative.includes('**') || relative.at(-1).endsWith('secret')) continue;
      const path = `${protocol}.middlewares._name_.${relative.join('.')}`;
      const parts = path.split('.');
      if (known.has(path) || parts.some((_, index) => index < parts.length - 1 && leaves.has(parts.slice(0, index + 1).join('.')))) continue;
      result.push({ ...entry, path });
    }
  }
  return result;
}

function crdEntries(kind, schema, casing) {
  const entries = [{ path: `${kind}.spec`, description: schema.description ?? 'Middleware specification.', source: CRD_SOURCE }];
  for (const [path, node] of schemaNodes(schema, [])) {
    path.filter((part) => part !== '_index_').forEach((part) => remember(casing, part));
    const full = `${kind}.spec.${path.join('.')}`.toLowerCase();
    const description = crdDescription(node.description);
    entries.push({ path: full, description, source: CRD_SOURCE });
    if (node['x-kubernetes-preserve-unknown-fields']) entries.push({ path: `${full}.**`, description, source: CRD_SOURCE });
    else if (node.additionalProperties) {
      entries.push({ path: `${full}._name_`, description, source: CRD_SOURCE });
      if (!['string', 'integer', 'number', 'boolean'].includes(node.additionalProperties.type)) entries.push({ path: `${full}._name_.**`, description, source: CRD_SOURCE });
    }
  }
  return entries;
}

function* schemaNodes(node, path) {
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    yield [[...path, key], child];
    yield* schemaNodes(child, [...path, key]);
    if (child.type === 'array' && child.items?.type === 'object') yield* schemaNodes(child.items, [...path, key, '_index_']);
  }
}

function crdDescription(value) {
  if (!value) return 'Traefik middleware option.';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.replace(/\s*More info: \S+\s*$/, '');
}

function remember(casing, value) {
  const lower = value.toLowerCase();
  if (lower !== value && !casing.has(lower)) casing.set(lower, value);
}

function extractTables(documents, section) {
  const entries = [];
  for (const { doc, text } of documents) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('|')) continue;
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
      if (cells.length < 2 || /^:?-+:?$/.test(cells[0])) continue;
      const candidates = [...cells[0].matchAll(/`([^`]+)`/g)].map((match) => match[1]);
      const anchorText = /<a\b[^>]*>([^<]+)<\/a>/.exec(cells[0])?.[1];
      if (anchorText) candidates.push(anchorText.replace(/`/g, ''));
      for (const candidate of candidates) {
        const normalized = normalizePath(candidate, section);
        if (!normalized) continue;
        entries.push({
          path: normalized,
          description: stripMarkup(cells[1]) || 'Traefik configuration option.',
          source: `https://doc.traefik.io/traefik/${doc.replace(/^docs\/content\//, '').replace(/\.md$/, '/')}`,
        });
      }
    }
    if (section === 'dynamic') {
      for (const block of text.matchAll(/```ya?ml[^\n]*\n([\s\S]*?)```/g)) {
        if (/^(?:http|tcp|udp|tls):/m.test(block[1])) entries.push(...flattenYaml(block[1], section, doc));
      }
    }
  }
  return dedupe(entries);
}

// docker-labels.yml lists every label with sample names; middleware labels come from the middleware pages instead.
function extractLabelList(text, doc) {
  const entries = [];
  for (const match of text.matchAll(/^- "(traefik\.[^="]+)=/gm)) {
    const parts = match[1].toLowerCase().replace(/\[\d+\]/g, '._index_').split('.').map((part) => (/^name\d+$/.test(part) ? '_name_' : part));
    if (['routers', 'services', 'middlewares', 'serverstransports', 'stores'].includes(parts[2])) parts[3] = '_name_';
    const path = parts.join('.');
    if (isMiddlewareOption({ path: path.slice('traefik.'.length) })) continue;
    entries.push({ path, description: 'Official Traefik label.', source: sourceUrl(doc) });
  }
  return entries;
}

function flattenYaml(text, section, doc, casing) {
  // The v3.8 static reference repeats its top-level `core` key.
  const parsed = parseDocument(text, { uniqueKeys: false });
  if (parsed.errors.length || !isMap(parsed.contents)) return [];
  const entries = [];
  walk(parsed.contents, [], entries, section, doc, casing);
  return dedupe(entries);
}

function walk(node, current, entries, section, doc, casing) {
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;
      const rawKey = String(pair.key.value);
      let key = rawKey.toLowerCase();
      // The reference files spell free-form map keys as name0, name1.
      if (isVariableName(current, section) || /^name\d+$/.test(key)) key = '_name_';
      else if (casing && current[1] === 'serverstransports') remember(casing, rawKey);
      const next = [...current, key];
      entries.push({ path: next.join('.'), description: 'Official Traefik configuration field.', source: sourceUrl(doc) });
      // Plugin provider settings are defined by each plugin.
      if (section === 'static' && next.join('.') === 'providers.plugin._name_') {
        entries.push({ path: `${next.join('.')}.**`, description: 'Plugin provider setting.', source: sourceUrl(doc) });
        continue;
      }
      walk(pair.value, next, entries, section, doc, casing);
    }
  } else if (isSeq(node)) {
    for (const item of node.items) walk(item, [...current, '_index_'], entries, section, doc, casing);
  }
}

function isVariableName(current, section) {
  const last = current[current.length - 1];
  if (['entrypoints', 'certificatesresolvers', 'names', 'additionallabels', 'plugins', 'localplugins'].includes(last)) return true;
  if (section === 'static' && current.join('.') === 'providers.plugin') return true;
  return section !== 'static' && ['routers', 'services', 'middlewares', 'serverstransports', 'options', 'stores'].includes(last);
}

function normalizePath(value, section) {
  let result = value.trim().replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\[(?:n|\d+)\]/gi, '._index_');
  if (section === 'labels' && !result.toLowerCase().startsWith('traefik.')) return undefined;
  result = result
    .replace(/<[^>]*name[^>]*>/gi, '_name_')
    .replace(/_name_/gi, '_name_')
    .replace(/\.{2,}/g, '.')
    .replace(/^--/, '')
    .toLowerCase();
  if (!/^[a-z0-9_.-]+$/.test(result)) return undefined;
  return result;
}

function addParents(entries) {
  const result = [...entries];
  for (const entry of entries) {
    const parts = entry.path.split('.');
    while (parts.length > 1) {
      parts.pop();
      result.push({ path: parts.join('.'), description: 'Traefik configuration section.', source: entry.source });
    }
  }
  return dedupe(result).sort((a, b) => a.path.localeCompare(b.path));
}

function dedupe(entries) {
  const result = new Map();
  for (const entry of entries) if (!result.has(entry.path)) result.set(entry.path, entry);
  return [...result.values()];
}

function stripMarkup(value) {
  return stripHtmlTags(value).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').trim();
}

function stripHtmlTags(value) {
  let result = '';
  let tag = '';
  let insideTag = false;
  for (const character of value) {
    if (character === '<') {
      insideTag = true;
      tag = '';
    } else if (insideTag && character === '>') {
      if (/^br\s*\/?$/i.test(tag.trim())) result += ' ';
      insideTag = false;
      tag = '';
    } else if (insideTag) {
      tag += character;
    } else if (character !== '>') {
      result += character;
    }
  }
  return result;
}

function sourceUrl(doc) {
  return `https://doc.traefik.io/traefik/${doc.replace(/^docs\/content\//, '').replace(/\.md$/, '/')}`;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
