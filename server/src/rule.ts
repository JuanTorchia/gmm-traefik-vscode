import { ServerSettings } from './model';

export type RuleSyntax = 'v2' | 'v3';

/** A matcher call with the literal values of its arguments. */
export interface MatcherCall {
  name: string;
  args: string[];
  /** Inside an odd number of “!”. */
  negated: boolean;
}

export interface ParsedRule {
  calls: MatcherCall[];
  /** Every matcher name, including those after a syntax error. */
  matchers: string[];
  /** Offsets of the values between single quotes, quotes included. */
  singleQuoted: Array<[number, number]>;
  /** Identifiers and variables outside quotes, which a template or Compose may replace with anything. */
  bare: string[];
  error?: string;
}

interface Token {
  type: 'name' | 'string' | 'operator' | 'newline' | 'invalid' | 'other' | 'end';
  text: string;
  start: number;
  /** Why an invalid token cannot be read. */
  error?: string;
}

class RuleSyntaxError extends Error {}

const UNBALANCED = 'Unbalanced Traefik rule expression.';
const SINGLE_QUOTES = 'Traefik rules do not accept single quotes. Use backticks, as in Host(`example.com`).';
const INVALID_ESCAPE = 'Invalid escape sequence in a double-quoted value. Use backticks for values with backslashes.';
const GO_ESCAPE = /\\(?:[abfnrtv\\"]|x[0-9a-f]{2}|[0-3][0-7]{2}|u[0-9a-f]{4}|U[0-9a-f]{8})/gi;
const WORD_OPERATORS: Record<string, string> = { and: '&&', or: '||', not: '!' };

/** Splits a rule as the Go scanner does, because Traefik reads rules as Go expressions. */
function tokenize(rule: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /(?<space>[ \t\r]+|\/\*[^\n]*?\*\/|\/\/[^\n]*)|(?<newline>\n)|(?<variable>\$\{[^}]*\}|\$\w+)|(?<name>[\p{L}_][\p{L}\p{Nd}_]*)|(?<string>`[^`]*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(?<quote>[`"'])|(?<operator>&&|\|\||[!(),])|(?<other>[&|]|[\s\S])/uy;
  for (let match = pattern.exec(rule); match; match = pattern.exec(rule)) {
    const { space, newline, variable, name, string, quote, operator } = match.groups!;
    if (space !== undefined) continue;
    const [text] = match;
    const start = match.index;
    if (newline !== undefined) {
      // Go ends the expression at a line break, unless an operator, "(" or "," comes before it.
      const last = tokens.at(-1);
      if (last && (last.type !== 'operator' || last.text === ')') && last.type !== 'newline') tokens.push({ type: 'newline', text, start });
    } else if (name !== undefined || variable !== undefined) tokens.push({ type: 'name', text, start });
    else if (operator !== undefined) tokens.push({ type: 'operator', text, start });
    else if (quote !== undefined) tokens.push({ type: 'invalid', text, start, error: UNBALANCED });
    else if (string === undefined) tokens.push({ type: 'other', text, start });
    else if (text.startsWith('\'')) tokens.push({ type: 'invalid', text, start, error: SINGLE_QUOTES });
    else if (text.startsWith('"') && text.replace(GO_ESCAPE, '').includes('\\')) tokens.push({ type: 'invalid', text, start, error: INVALID_ESCAPE });
    else tokens.push({ type: 'string', text, start });
  }
  while (tokens.at(-1)?.type === 'newline') tokens.pop();
  return tokens;
}

class RuleParser {
  readonly calls: MatcherCall[] = [];
  private index = 0;
  private negated = false;

  constructor(private readonly rule: string, private readonly tokens: Token[]) {}

  parse(): void {
    this.expression();
    if (this.token.type === 'end') return;
    if (this.token.text === ')') throw new RuleSyntaxError(UNBALANCED);
    throw new RuleSyntaxError(this.missingOperator());
  }

  private get token(): Token {
    return this.tokens[this.index] ?? { type: 'end', text: '', start: this.rule.length };
  }

  private accept(operator: string): boolean {
    if (this.token.type !== 'operator' || this.token.text !== operator) return false;
    this.index += 1;
    return true;
  }

  private expression(): void {
    do this.operand(); while (this.accept('&&') || this.accept('||'));
  }

  private operand(): void {
    const outer = this.negated;
    while (this.accept('!')) this.negated = !this.negated;
    if (this.accept('(')) {
      this.expression();
      this.close();
    } else {
      this.matcher();
    }
    this.negated = outer;
  }

  private matcher(): void {
    const { type, text, error } = this.token;
    if (type === 'end') throw new RuleSyntaxError('The rule ends where a matcher such as Host(`example.com`) is expected.');
    if (error) throw new RuleSyntaxError(error);
    if (type !== 'name') throw new RuleSyntaxError(`Expected a matcher such as Host(\`example.com\`), found “${describe(text)}”.`);
    this.index += 1;
    if (this.token.text === ':') throw new RuleSyntaxError(`“${text}:value” is Traefik v1 syntax. Use ${text}(\`value\`).`);
    if (!this.accept('(')) throw new RuleSyntaxError(`Expected a matcher such as Host(\`example.com\`), found “${text}”.`);
    this.calls.push({ name: text, args: this.arguments(), negated: this.negated });
  }

  private arguments(): string[] {
    const args: string[] = [];
    while (!this.accept(')')) {
      args.push(this.argument());
      if (this.accept(',')) continue;
      this.close();
      break;
    }
    return args;
  }

  private argument(): string {
    const { type, text, error, start } = this.token;
    if (error) throw new RuleSyntaxError(error);
    if (type === 'string') {
      this.index += 1;
      return text.slice(1, -1);
    }
    while (this.token.type !== 'end' && ![',', ')'].includes(this.token.text)) this.index += 1;
    if (this.token.type === 'end') throw new RuleSyntaxError(UNBALANCED);
    const value = this.rule.slice(start, this.token.start).trim();
    throw new RuleSyntaxError(value ? `Put the matcher value “${value}” between backticks.` : `Expected a value between backticks, found “${text}”.`);
  }

  private close(): void {
    if (this.accept(')')) return;
    if (this.token.type === 'end' || this.token.error === UNBALANCED) throw new RuleSyntaxError(UNBALANCED);
    const previous = this.tokens[this.index - 1];
    if (previous.type === 'string') {
      throw new RuleSyntaxError(this.token.error ?? `Expected “,” or “)” after ${previous.text}, found “${describe(this.token.text)}”.`);
    }
    throw new RuleSyntaxError(this.missingOperator());
  }

  private missingOperator(): string {
    const { type, text } = this.token;
    if (text === '&' || text === '|') return `Traefik rules combine matchers with “${text}${text}”, not “${text}”.`;
    if (type === 'newline') return 'Traefik ends the rule at this line break. Put “&&” or “||” at the end of the line, not at the start of the next one.';
    const word = WORD_OPERATORS[text.toLowerCase()];
    if (type === 'name' && word) return `Traefik rules use “${word}”, not “${text}”.`;
    if (type === 'name' || text === '!' || text === '(') return `Missing “&&” or “||” before “${text}”.`;
    return `Unexpected “${describe(text)}” in the Traefik rule.`;
  }
}

export function parseRule(rule: string): ParsedRule {
  const tokens = tokenize(rule);
  const parser = new RuleParser(rule, tokens);
  let error: string | undefined;
  try {
    parser.parse();
  } catch (reason) {
    if (!(reason instanceof RuleSyntaxError)) throw reason;
    error = reason.message;
  }
  const names = tokens.filter((token) => token.type === 'name');
  return {
    calls: parser.calls,
    matchers: names.filter((token) => tokens[tokens.indexOf(token) + 1]?.text === '(' && !(token.text.toLowerCase() in WORD_OPERATORS)).map((token) => token.text),
    singleQuoted: tokens.filter((token) => token.error === SINGLE_QUOTES).map((token) => [token.start, token.start + token.text.length]),
    bare: names.map((token) => token.text),
    error,
  };
}

function describe(text: string): string {
  return text === '\n' ? 'line break' : text;
}

type ArgumentCount = readonly number[] | 'any' | 'pairs';

const HTTP_V2: Record<string, ArgumentCount> = {
  Host: 'any', HostHeader: 'any', HostRegexp: 'any', ClientIP: 'any', Path: 'any', PathPrefix: 'any', Method: 'any',
  Headers: 'pairs', HeadersRegexp: 'pairs', Query: 'pairs',
};
const HTTP_V3: Record<string, ArgumentCount> = {
  ClientIP: [1], Method: [1], Host: [1], HostRegexp: [1], Path: [1], PathRegexp: [1], PathPrefix: [1],
  Header: [2], HeaderRegexp: [2], Query: [1, 2], QueryRegexp: [1, 2],
};
const TCP_V2: Record<string, ArgumentCount> = { ALPN: 'any', ClientIP: 'any', HostSNI: 'any', HostSNIRegexp: 'any' };
const TCP_V3: Record<string, ArgumentCount> = { ALPN: [1], ClientIP: [1], HostSNI: [1], HostSNIRegexp: [1] };

export interface RuleFinding {
  code: 'traefik-rule-syntax' | 'traefik-rule-version' | 'traefik-rule-matcher';
  message: string;
}

export function syntaxOf(version: ServerSettings['version']): RuleSyntax {
  return version === '2.11' ? 'v2' : 'v3';
}

export function unknownMatchers(names: readonly string[], protocol: string, syntax: RuleSyntax): RuleFinding[] {
  const matchers = matchersOf(protocol, syntax);
  return names.flatMap((name): RuleFinding[] => {
    if (canonicalMatcher(matchers, name)) return [];
    if (protocol === 'http' && syntax === 'v3' && /^headers(?:regexp)?$/i.test(name)) {
      return [{ code: 'traefik-rule-version', message: `Matcher ${name} is v2 syntax; use ${name.replace(/^(header)s/i, '$1')} in v3.` }];
    }
    const spelling = Object.keys(matchers).find((matcher) => matcher.toLowerCase() === name.toLowerCase());
    return [{
      code: 'traefik-rule-matcher',
      message: spelling
        ? `Traefik does not accept the matcher “${name}” with this capitalization; use ${spelling}.`
        : `Unknown ${protocol.toUpperCase()} matcher “${name}” for ${syntax}.`,
    }];
  });
}

export function invalidArguments(calls: readonly MatcherCall[], protocol: string, syntax: RuleSyntax): RuleFinding[] {
  const matchers = matchersOf(protocol, syntax);
  return calls.flatMap(({ name, args }): RuleFinding[] => {
    const matcher = canonicalMatcher(matchers, name);
    if (!matcher) return [];
    if (args.length === 0 || args.includes('')) return [{ code: 'traefik-rule-syntax', message: `Matcher ${name} has an empty value.` }];
    if (acceptsArguments(matcher, matchers[matcher], args)) return [];
    const older = matchersOf(protocol, 'v2')[matcher];
    if (syntax === 'v3' && older && acceptsArguments(matcher, older, args)) {
      return [{ code: 'traefik-rule-version', message: `Matcher ${name} with ${args.length} values is v2 syntax; in v3 repeat the matcher for each value and join them with “||”.` }];
    }
    const wanted = matchers[matcher];
    const expected = typeof wanted === 'string' ? 'name and value pairs' : `${wanted.join(' or ')} value${wanted.at(-1) === 1 ? '' : 's'}`;
    return [{ code: 'traefik-rule-syntax', message: `Matcher ${name} takes ${expected} in ${syntax}, but it has ${args.length}.` }];
  });
}

function matchersOf(protocol: string, syntax: RuleSyntax): Record<string, ArgumentCount> {
  if (protocol === 'http') return syntax === 'v2' ? HTTP_V2 : HTTP_V3;
  return syntax === 'v2' ? TCP_V2 : TCP_V3;
}

/** Traefik registers each matcher as documented, in lower case, in upper case and capitalized. */
function canonicalMatcher(matchers: Record<string, ArgumentCount>, name: string): string | undefined {
  return Object.keys(matchers).find((matcher) => {
    const lower = matcher.toLowerCase();
    return [matcher, lower, matcher.toUpperCase(), lower.charAt(0).toUpperCase() + lower.slice(1)].includes(name);
  });
}

function acceptsArguments(matcher: string, count: ArgumentCount, args: readonly string[]): boolean {
  if (count === 'any') return true;
  if (count !== 'pairs') return count.includes(args.length);
  // The v2 Query matcher also takes a pair as a single "name=value".
  const values = matcher === 'Query' ? args.flatMap((arg) => (arg.includes('=') ? ['', ''] : [''])) : args;
  return values.length % 2 === 0;
}

/**
 * Finds the edits that turn the single quotes of a rule into backticks. `source` is the text of the value in
 * the file, where YAML and TOML may add their own quotes, double single quotes or fold lines.
 */
export function backtickEdits(rule: string, singleQuoted: ReadonlyArray<[number, number]>, source: string): Array<[number, number]> | undefined {
  if (singleQuoted.length === 0 || singleQuoted.some(([start, end]) => rule.slice(start, end).includes('`'))) return undefined;
  const quotes = new Set(singleQuoted.flatMap(([start, end]) => [start, end - 1]));
  const edits: Array<[number, number]> = [];
  let cursor = /^(?:[|>][^\n]*\n|"""|'''|["'])?\s*/.exec(source)![0].length;
  for (let index = /^\s*/.exec(rule)![0].length; edits.length < quotes.size; index += 1) {
    if (/\s/.test(rule[index])) {
      const blank = /^\s+/.exec(source.slice(cursor));
      if (!blank) return undefined;
      cursor += blank[0].length;
      while (/\s/.test(rule[index + 1] ?? '')) index += 1;
      continue;
    }
    if (source.startsWith('{{', cursor)) {
      // The analyzer replaces a template action with a placeholder of the same length.
      const length = source.indexOf('}}', cursor) + 2 - cursor;
      if (!/^temp[late_]*$/.test(rule.slice(index, index + length))) return undefined;
      index += length - 1;
      cursor += length;
      continue;
    }
    if (source[cursor] !== rule[index]) return undefined;
    const length = rule[index] === '\'' && source[cursor + 1] === '\'' && rule[index + 1] !== '\'' ? 2 : 1;
    if (quotes.has(index)) edits.push([cursor, cursor + length]);
    cursor += length;
  }
  return edits;
}
