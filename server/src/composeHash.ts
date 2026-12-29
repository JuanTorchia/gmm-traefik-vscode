// The MD5 and bcrypt hashes that basicAuth accepts, with any escaping of their "$".
const HASH = /(?:\$+(?:apr1|1)\$+[./0-9A-Za-z]{1,8}\$+[./0-9A-Za-z]{22}|\$+2[abxy]?\$+\d\d\$+[./0-9A-Za-z]{53})(?![./0-9A-Za-z])/g;

/** Offsets of the "$" to double in the password hashes that Compose would break by reading part of them as a variable. */
export function unescapedHashDollars(text: string): number[] {
  return [...text.matchAll(HASH)].flatMap((hash) => {
    const single = [...hash[0].matchAll(/(?<!\$)\$(?!\$)/g)];
    // Compose keeps a "$" that does not start a variable name, as in "$2y$05$".
    return single.some(({ index }) => /[A-Za-z_]/.test(hash[0][index + 1])) ? single.map(({ index }) => hash.index + index) : [];
  });
}
