/** A goal a tutor suggested (D67): what it would be called, and why. */
export interface Suggested {
  title: string;
  why: string;
}

/**
 * A tutor that replies in prose ends its reply with lines like "GOAL: Learn the chain rule | It is
 * used in every later step." This takes them out of the text: what is left to read, and the goals to
 * offer as buttons. Lines that don't name a goal in a few words stay as text.
 */
export function suggestedGoals(text: string): { rest: string; goals: Suggested[] } {
  const goals: Suggested[] = [];
  const rest: string[] = [];
  for (const line of text.split("\n")) {
    const said = /^\s*(?:[-*•]\s*)?\**GOAL:\**\s*(.+)$/.exec(line)?.[1];
    const [name = "", ...why] = (said ?? "").split("|");
    const title = name.replace(/[*`]/g, "").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
    if (!said || title.length < 6 || title.length > 120 || goals.length >= 6) {
      rest.push(line);
      continue;
    }
    if (!goals.some((g) => g.title.toLowerCase() === title.toLowerCase())) goals.push({ title, why: why.join("|").replace(/\s+/g, " ").trim().slice(0, 300) });
  }
  return { rest: rest.join("\n").trimEnd(), goals };
}
