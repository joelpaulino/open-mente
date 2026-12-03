/** A goal a tutor suggested (D67): what it would be called, and why. */
export interface Suggested {
  title: string;
  why: string;
}

/**
 * A tutor that replies in prose ends its reply with lines like "GOAL: Learn the chain rule | It is
 * used in every later step." This takes them out of the text: what is left to read, and the goals to
 * offer as buttons. Lines that don't name a goal in a few words stay as text. `streaming`: the reply
 * is still arriving, so a goal line that isn't finished yet is held back instead of flashing by.
 */
export function suggestedGoals(text: string, streaming = false): { rest: string; goals: Suggested[] } {
  const goals: Suggested[] = [];
  const rest: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    // In a list, bold, or with a Windows line ending: still a goal line. Inside a code block: text.
    const said = fenced ? undefined : /^\s*(?:[-*•]\s*|\d+[.)]\s*)?\**GOAL\**:\**\s*(.+?)\r?$/.exec(line)?.[1];
    const [name = "", ...why] = (said ?? "").split("|");
    const title = name.replace(/[*`]/g, "").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
    if (!said || title.length < 3 || title.length > 120 || goals.length >= 6) {
      // A goal line still being written (the reply is streamed) isn't shown half-made.
      if (!(streaming && !fenced && /^\s*(?:[-*•]\s*|\d+[.)]\s*)?\**GOAL/.test(line))) rest.push(line);
      continue;
    }
    if (!goals.some((g) => g.title.toLowerCase() === title.toLowerCase())) goals.push({ title, why: why.join("|").replace(/\s+/g, " ").trim().slice(0, 300) });
  }
  return { rest: rest.join("\n").trimEnd(), goals };
}
