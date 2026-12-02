import { z } from "zod";

/**
 * Reading what a model wrote, leniently. A reply costs money, so an upper limit is something to trim
 * to, never to fail on: a list with one item too many keeps its first ones, and text that runs long is
 * cut at a word. Only what's missing or unusable should send the model back to try again.
 */

/** Cut text to `max` characters at a word, without leaving a formula or code block open. */
export function clip(t: string, max: number): string {
  if (t.length <= max) return t;
  let cut = t.slice(0, max - 1);
  // Not in the middle of a character made of two UTF-16 units.
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  // At a word, unless that would throw most of it away (text with little whitespace).
  const atWord = cut.replace(/\s+\S*$/, "");
  if (atWord.length >= max * 0.6) cut = atWord;
  // An unclosed code fence is closed; an unclosed $formula$ is dropped (half a formula renders as noise).
  const fenced = (cut.match(/```/g) ?? []).length % 2 === 1;
  if (!fenced && (cut.replace(/\\\$/g, "").match(/\$/g) ?? []).length % 2 === 1) cut = cut.slice(0, cut.lastIndexOf("$")).trimEnd();
  return fenced ? `${cut}\n…\n\`\`\`` : `${cut}…`;
}

/** Text of at least `min` characters (after trimming), clipped to `max`. */
export const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .transform((t) => clip(t, max));

/** Optional text: empty or missing is null. */
export const optionalText = (max: number) =>
  z
    .string()
    .nullish()
    .transform((t) => (t?.trim() ? clip(t.trim(), max) : null));

/** A list that keeps its first `max` items. */
export const atMost = <T extends z.ZodType>(max: number, item: T) => z.array(item).transform((a) => a.slice(0, max));

/** A list whose items are kept when they parse and dropped when they don't, up to `max`. */
export const validItems = <T extends z.ZodType>(max: number, item: T) =>
  z.array(z.unknown()).transform((a) =>
    a
      .flatMap((x) => {
        const r = item.safeParse(x);
        return r.success ? [r.data as z.infer<T>] : [];
      })
      .slice(0, max),
  );
