/**
 * The background a research space's material takes for granted (RS3), from its path's assumptions.
 * The planner writes those as "assumes: …" (other notes it leaves there aren't background). Each is
 * returned as a short phrase a goal can be named after, without repeats. Anything longer than a
 * few words is left out rather than turned into an awkward goal.
 */
export function assumedBackground(assumptions: readonly string[]): string[] {
  const out: string[] = [];
  for (const a of assumptions) {
    const said = /^\s*(?:[-•*]\s*)?assumes\s*:\s*(.+?)\s*$/i.exec(a)?.[1];
    if (!said) continue;
    // One assumption can name several things: "linear algebra; basic probability".
    for (const part of said.split(/\s*;\s*/)) {
      const topic = part.replace(/[.\s]+$/, "").trim();
      // Only a subject in a few words can name a goal: a sentence, a leftover clause of one, or "nothing" is not offered.
      const words = topic.split(/\s+/).length;
      if (topic.length < 3 || topic.length > 80 || words > 8 || /^(you|we|they|it|this|that|these|those|which|and|but|so|no|none|nothing|the learner|the reader)\b/i.test(topic)) continue;
      if (!out.some((x) => x.toLowerCase() === topic.toLowerCase())) out.push(topic);
    }
  }
  return out.slice(0, 8);
}

/** What a goal for one of them is called. */
export const backgroundGoal = (topic: string) => `Learn ${topic}`;
