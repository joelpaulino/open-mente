/**
 * A resource's title as a link. A link the learner added opens directly; otherwise a "find it" link
 * searches the web for the title. Suggested resources come without links on purpose (DESIGN D35: a
 * model-written URL is often made up), so the search is built here from the title, never by a model.
 */
export function searchUrl(title: string): string {
  return `https://duckduckgo.com/?q=${encodeURIComponent(title)}`;
}

export function ResourceTitle({ title, url }: { title: string; url?: string | null }) {
  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer noopener">
        <strong>{title}</strong>
      </a>
    );
  }
  return (
    <>
      <strong>{title}</strong>{" "}
      <a className="find-link" href={searchUrl(title)} target="_blank" rel="noreferrer noopener" title={`Search the web for "${title}"`}>
        find it ↗
      </a>
    </>
  );
}

/**
 * "Covers: Vectors, Matrices (Lectures 1–10); Eigenvalues (Lecture 21)": concepts that share a
 * locator are listed together, so a long locator isn't repeated after every concept.
 */
export function coversText(concepts: { conceptId: string; locator: string | null; assign?: boolean }[], title: (id: string) => string): string {
  const groups = new Map<string, string[]>();
  for (const c of concepts) {
    const key = c.locator ?? "";
    groups.set(key, [...(groups.get(key) ?? []), `${title(c.conceptId)}${c.assign ? " (assigned reading)" : ""}`]);
  }
  return [...groups].map(([locator, names]) => `${names.join(", ")}${locator ? ` (${locator})` : ""}`).join("; ");
}
