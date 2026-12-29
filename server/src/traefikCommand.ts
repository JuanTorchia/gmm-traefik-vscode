import { ServerSettings } from './model';

type CatalogVersion = ServerSettings['version'];

export interface CommandArgument {
  text: string;
  start: number;
  end: number;
}

const INTERPOLATION = /\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/;
const INTERPOLATION_DEFAULT = /\$\{[A-Za-z_][A-Za-z0-9_]*:?-([^${}]*)\}/;

/**
 * Catalogs that describe the Traefik release an image runs, or undefined when it is not Traefik or the
 * catalogs do not cover it (v1, pre-releases, custom tags). Both are returned when the tag is not known.
 */
export function traefikImageCatalogs(image: string): CatalogVersion[] | undefined {
  let resolved = image;
  while (INTERPOLATION_DEFAULT.test(resolved)) resolved = resolved.replace(INTERPOLATION_DEFAULT, (_, value: string) => value);
  const match = /^(?:.*\/)?traefik(?::([^@]*))?(@.+)?$/i.exec(resolved);
  if (!match) return undefined;
  const [, tag, digest] = match;
  if (tag === undefined) return digest ? ['2.11', '3.8'] : ['3.8'];
  if (INTERPOLATION.test(tag)) return ['2.11', '3.8'];
  if (tag !== 'latest' && (!/^v?[23](?:[.-]|$)/.test(tag) || /-(?:alpha|beta|ea|rc)/i.test(tag))) return undefined;
  // A default tag can be overridden from the environment.
  if (INTERPOLATION.test(image)) return ['2.11', '3.8'];
  return /^v?2/.test(tag) ? ['2.11'] : ['3.8'];
}

export function isTraefikImage(image: string): boolean {
  return /^(?:.*\/)?traefik(?:[:@]|$)/i.test(image);
}

/** Whether a Compose `entrypoint` still hands `command` to Traefik as its arguments. */
export function runsTraefik(entrypoint: readonly string[]): boolean {
  return entrypoint.length === 1 && /^(?:.*\/)?(?:traefik|entrypoint\.sh)$/.test(entrypoint[0]);
}

/** Splits a string command as Compose does: quotes and backslashes, stopping at shell operators. */
export function splitCommand(command: string): string[] {
  const args: string[] = [];
  let current: string | undefined;
  let quote: string | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (char === '\\' && quote !== '\'') {
      index += 1;
      // A backslash at the end of a line continues it.
      if (command[index] !== '\n') current = (current ?? '') + (command[index] ?? '');
    } else if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
    } else if (char === '"' || char === '\'') {
      quote = char;
      current ??= '';
    } else if (/\s/.test(char)) {
      if (current !== undefined) args.push(current);
      current = undefined;
    } else if (/[;&|<>]/.test(char)) {
      break;
    } else {
      current = (current ?? '') + char;
    }
  }
  if (current !== undefined) args.push(current);
  return args;
}

/** The arguments Traefik reads as flags, following its own command-line parser. */
export function flagArguments(args: readonly CommandArgument[]): CommandArgument[] {
  const flags: CommandArgument[] = [];
  let index = 0;
  if (args[index]?.text === 'traefik') index += 1;
  if (args[index]?.text === 'healthcheck') index += 1;
  for (; index < args.length; index += 1) {
    const { text } = args[index];
    if (text === '--' || !/^-./.test(text)) break;
    flags.push(args[index]);
    // Without "=", the next argument may be the value, which can be a negative number.
    if (!text.includes('=') && /^(?:[^-]|-\d)/.test(args[index + 1]?.text ?? '')) index += 1;
  }
  const names = flags.map((flag) => flagName(flag.text).toLowerCase());
  // Traefik ignores every other flag when it prints its help or reads a configuration file.
  return names.some((name) => ['h', 'help', 'configfile'].includes(name)) ? [] : flags;
}

/** The value of each flag. Traefik reads a flag without a value as "true". */
export function flagValues(args: readonly CommandArgument[], flags: readonly CommandArgument[]): string[] {
  return flags.map((flag) => {
    const separator = flag.text.indexOf('=');
    const next = args[args.indexOf(flag) + 1];
    const value = separator >= 0 ? flag.text.slice(separator + 1) : next && !flags.includes(next) ? next.text : 'true';
    // Go also accepts these spellings of true.
    return /^[1t]$/i.test(value) ? 'true' : value;
  });
}

/** Whether every argument is a flag or its value, so that no option is left unread. */
export function readsEveryArgument(args: readonly CommandArgument[], flags: readonly CommandArgument[]): boolean {
  const last = flags.at(-1);
  if (!last) return false;
  const rest = args.length - 1 - args.indexOf(last);
  return rest === 0 || (rest === 1 && !last.text.includes('=') && args.at(-1)?.text !== '--');
}

export function flagName(argument: string): string {
  return argument.replace(/^--?/, '').replace(/=[\s\S]*$/, '');
}
