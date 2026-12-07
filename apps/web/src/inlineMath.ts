/**
 * Where the formula opened by the "$" at `i` ends (the index of its closing "$"), or -1 when that
 * "$" is not a formula's but a dollar sign. Writers put prices in text ("grapes cost $2.40 per pound
 * … with a \$20 bill"), and pairing every two "$" set the words between them as a formula. So: "\$"
 * is always a dollar sign; a formula closes on its own line, isn't followed by a digit (the next
 * price) and holds no run of plain words; and one that starts with a digit, as a price does, also
 * doesn't end in a space and closes its brackets.
 * The worksheet PDF reads text the same way (the gateway's `worksheet/inline-math.ts`): keep the two alike.
 */
export function mathEnd(text: string, i: number): number {
  const escaped = (k: number) => {
    let n = 0;
    while (text[k - 1 - n] === "\\") n++;
    return n % 2 === 1;
  };
  if (text[i] !== "$" || escaped(i)) return -1;
  let j = i + 1;
  while (j < text.length && text[j] !== "\n" && !(text[j] === "$" && !escaped(j))) j++;
  if (text[j] !== "$") return -1;
  const body = text.slice(i + 1, j);
  if (!body.trim()) return -1;
  // Without its commands ("\text{ m/s}", "\cdot") and escaped characters: what is left of a formula has no sentence in it.
  const bare = body.replace(/\\[a-zA-Z]+(\{[^{}]*\})?|\\./g, " ");
  if (/\d/.test(text[j + 1] ?? "") || /\p{L}{2,}\s+\p{L}{2,}/u.test(bare)) return -1;
  if (/^\d/.test(body)) {
    const count = (c: string) => bare.split(c).length - 1;
    if (/\s$/.test(body) || count("(") !== count(")") || count("{") !== count("}")) return -1;
  }
  return j;
}

/** Text outside formulas as it is read: "\$" is a dollar sign. */
export const plainDollars = (text: string): string => text.replace(/\\\$/g, "$");
