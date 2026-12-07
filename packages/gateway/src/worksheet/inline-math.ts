/**
 * Where the formula opened by the "$" at `i` ends (the index of its closing "$"), or -1 when that
 * "$" is not a formula's but a dollar sign. Writers put prices in text ("grapes cost $2.40 per pound
 * … with a \$20 bill"), and pairing every two "$" set the words between them as a formula. So:
 * "\$" is always a dollar sign, and a formula closes on its own line. A "$" with a digit right after
 * it may be a price, and is one when what would close it is no formula's end: nothing closes it,
 * the closing "$" has a digit after it (it is the next price), the text before the closing "$" ends
 * in a space, or it leaves off in the middle and text runs straight on after the "$" (the closing
 * "$" opens something of its own: "costs $20. Find **$x$**"). Any other "$…$" is a formula, as it always was: only a "$" that looks like a price is
 * ever read as one.
 * The page reads text the same way (the web app's `inlineMath.ts`): keep the two alike.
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
  if (/^\.?\d/.test(body)) {
    const after = text[j + 1] ?? "";
    // The closing "$" opens something of its own: text runs straight on after it, and what is before it leaves off
    // in the middle (an operator, an opening bracket, a comma, a quote, a table's bar or bold's stars; not an escaped one).
    const opens = /[\p{L}\p{N}\\({]/u.test(after) && /[*_([{/+\-=,<>:;|"]$/.test(body) && !escaped(j - 1);
    if (/\d/.test(after) || /\s$/.test(body) || opens) return -1;
  }
  return j;
}

/** Text outside formulas as it is read: "\$" is a dollar sign (and so is one a writer escaped twice). */
export const plainDollars = (text: string): string => text.replace(/\\+\$/g, "$");
