import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { InProgressItem } from "./api.ts";

const said = (i: InProgressItem) =>
  i.kind === "roadmap" ? `the roadmap for “${i.what}”` : i.kind === "lesson" ? `a lesson for “${i.what}”` : `the queued lesson on “${i.what}”`;

/**
 * On the model pages (D107): what is being created with the current models now, and that changing them cancels it.
 * A queued lesson is built again with the new models; a roadmap or a lesson asked for directly is asked for again.
 */
export function InProgressWarning() {
  const [items, setItems] = useState<InProgressItem[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      api
        .getInProgress()
        .then((r) => live && setItems(r))
        .catch(() => {});
    void read();
    const timer = setInterval(read, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  if (!items.length) return null;
  const queuedOnly = items.every((i) => i.kind === "queued");
  return (
    <p className="alert in-progress-warning" role="alert">
      <strong>Being created now: </strong>
      {items.map(said).join("; ")}. Changing the model cancels it.{" "}
      {queuedOnly
        ? "The queued lesson is built again with the new model."
        : items.some((i) => i.kind === "queued")
          ? "A queued lesson is built again with the new model; a roadmap or lesson you asked for directly has to be asked for again."
          : "You'll have to ask for it again once the model is changed."}
    </p>
  );
}
