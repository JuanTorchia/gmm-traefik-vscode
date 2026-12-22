const SECTIONS: Record<string, string> = {
  http: 'routers|services|middlewares|serversTransports',
  tcp: 'routers|services|middlewares|serversTransports',
  udp: 'routers|services',
  tls: 'certificates|options|stores',
};
const ROOT_KEY = /^(["']?)(http|tcp|udp|tls)\1\s*:(?=\s|$)(.*)$/;
const GO_TEMPLATE = /{{[\s\S]*?}}/g;
const IGNORED_LINE = /^\s*(?:#.*)?$/;

/** A Traefik section must be a direct child of its root key; the same words elsewhere belong to other tools. */
export function isDynamicYaml(text: string): boolean {
  let sections: string | undefined;
  let childIndent = Infinity;
  for (const line of text.replace(GO_TEMPLATE, '').split(/\r?\n/)) {
    if (IGNORED_LINE.test(line)) continue;
    const indent = line.search(/\S/);
    if (indent === 0) {
      const root = ROOT_KEY.exec(line);
      sections = root ? SECTIONS[root[2]] : undefined;
      childIndent = Infinity;
      if (sections && new RegExp(`^\\s*{\\s*(["']?)(?:${sections})\\1\\s*:`).test(root![3])) return true;
    } else if (sections && indent <= childIndent) {
      childIndent = indent;
      if (new RegExp(`^\\s+(["']?)(?:${sections})\\1\\s*:\\s*(?:[{[&*#].*)?$`).test(line)) return true;
    }
  }
  return false;
}
