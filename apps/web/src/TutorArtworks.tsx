import { useEffect, useState } from "react";
import * as api from "./api.ts";
import { ResourceTitle } from "./ResourceTitle.tsx";
import type { NamedWork } from "./suggested.ts";

/** What was found for a work, kept while the page is open: a reply shown again doesn't ask again. */
const looked = new Map<string, Promise<api.FoundArtwork | null>>();
const lookUp = (w: NamedWork) => {
  const key = `${w.artist ?? ""}|${w.title}`.toLowerCase();
  if (!looked.has(key)) {
    // One that couldn't be asked about (offline, the sources unreachable) is asked about again next time.
    looked.set(key, api.findArtwork(w.artist, w.title).catch(() => (looked.delete(key), null)));
  }
  return looked.get(key)!;
};

/** What the link to the work's own page is called. */
const pageName = (a: api.FoundArtwork) => (a.source !== "commons" ? "Museum page" : /wikipedia\.org/.test(a.pageUrl ?? "") ? "Wikipedia" : "Wikimedia Commons");

/**
 * The works of art a tutor named in a reply (D89), each looked up by the app: its picture with
 * where it is from, or, when no source has it, a link that searches the web for it. The tutor
 * names the work; it never supplies the picture or an address.
 */
export function TutorArtworks({ works }: { works: NamedWork[] }) {
  if (!works.length) return null;
  return (
    <div className="tutor-artworks">
      {works.map((w) => <TutorArtwork key={`${w.artist}|${w.title}`} work={w} />)}
    </div>
  );
}

function TutorArtwork({ work }: { work: NamedWork }) {
  const [found, setFound] = useState<api.FoundArtwork | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void lookUp(work).then((a) => current && setFound(a));
    return () => {
      current = false;
    };
  }, [work.artist, work.title]);
  const asked = [work.artist, work.title].filter(Boolean).join(", ");
  // The picture itself couldn't be loaded: the link to find it stands in.
  const [broken, setBroken] = useState(false);
  if (found === undefined) return <p className="hint tutor-artwork" role="status">Looking for {asked}…</p>;
  if (!found || broken) {
    return (
      <p className="tutor-artwork">
        <ResourceTitle title={asked} search />
      </p>
    );
  }
  return (
    <figure className="artwork tutor-artwork">
      <img src={found.image} alt={[found.title, found.artist].filter(Boolean).join(", ")} loading="lazy" onError={() => setBroken(true)} />
      <figcaption>
        <span>{[found.title, found.artist, found.dateText].filter(Boolean).join(", ")}</span>
        <span className="hint">
          {found.credit}
          {found.pageUrl ? <> · <a href={found.pageUrl} target="_blank" rel="noreferrer noopener">{pageName(found)}</a></> : null}
        </span>
      </figcaption>
    </figure>
  );
}
