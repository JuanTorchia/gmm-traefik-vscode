const fs = require('node:fs');
const path = require('node:path');
const { parseDocument, isMap, isSeq, isPair, isScalar } = require('yaml');

const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(ROOT, 'server/src/data/catalog.json');
const versions = {
  '2.11': {
    tag: 'v2.11',
    staticYaml: 'docs/content/reference/static-configuration/file.yaml',
    dynamicYaml: 'docs/content/reference/dynamic-configuration/file.yaml',
    labelDocs: ['docs/content/providers/docker.md', 'docs/content/routing/providers/docker.md'],
  },
  '3.8': {
    tag: 'v3.8',
    staticDocs: ['docs/content/reference/install-configuration/configuration-options.md'],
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
  },
};

async function main() {
  const result = { generatedFrom: 'Official Traefik reference documentation', versions: {} };
  for (const [version, source] of Object.entries(versions)) {
    const staticEntries = source.staticYaml
      ? flattenYaml(await fetchRaw(source.tag, source.staticYaml), 'static', source.staticYaml)
      : extractTables(await fetchMany(source.tag, source.staticDocs), 'static');
    const dynamicEntries = source.dynamicYaml
      ? flattenYaml(await fetchRaw(source.tag, source.dynamicYaml), 'dynamic', source.dynamicYaml)
      : extractTables(await fetchMany(source.tag, source.dynamicDocs), 'dynamic');
    const labels = extractTables(await fetchMany(source.tag, source.labelDocs), 'labels');
    result.versions[version] = {
      static: addParents(staticEntries),
      dynamic: addParents(dynamicEntries),
      labels: addParents(labels.filter((entry) => entry.path.startsWith('traefik.'))),
    };
  }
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
      for (const block of text.matchAll(/```ya?ml[^\n]*\n([\s\S]*?)```/g)) entries.push(...flattenYaml(block[1], section, doc));
    }
  }
  return dedupe(entries);
}

function flattenYaml(text, section, doc) {
  const parsed = parseDocument(text);
  if (parsed.errors.length || !isMap(parsed.contents)) return [];
  const entries = [];
  walk(parsed.contents, [], entries, section, doc);
  return dedupe(entries);
}

function walk(node, current, entries, section, doc) {
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;
      let key = String(pair.key.value).toLowerCase();
      if (isVariableName(current, section)) key = '_name_';
      const next = [...current, key];
      entries.push({ path: next.join('.'), description: 'Official Traefik configuration field.', source: sourceUrl(doc) });
      walk(pair.value, next, entries, section, doc);
    }
  } else if (isSeq(node)) {
    for (const item of node.items) walk(item, [...current, '_index_'], entries, section, doc);
  }
}

function isVariableName(current, section) {
  const last = current[current.length - 1];
  if (['entrypoints', 'certificatesresolvers', 'names', 'additionallabels', 'plugins', 'localplugins'].includes(last)) return true;
  return section !== 'static' && ['routers', 'services', 'middlewares', 'serverstransports', 'options', 'stores'].includes(last);
}

function normalizePath(value, section) {
  let result = value.trim().replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\[n\]/gi, '._index_');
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
