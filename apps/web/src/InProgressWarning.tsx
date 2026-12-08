import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { InProgressItem } from "./api.ts";

const said = (i: InProgressItem) =>
  i.kind === "roadmap" ? `the roadmap for “${i.what}”` : i.kind === "lesson" ? `a lesson being prepared for “${i.what}”` : `the queued lesson on “${i.what}”`;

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
  const them = items.length > 1 ? "them" : "it";
  const queued = items.some((i) => i.kind === "queued");
  const roadmap = items.some((i) => i.kind === "roadmap");
  const lesson = items.some((i) => i.kind === "lesson");
  return (
    <p className="alert in-progress-warning" role="alert">
      <strong>Being created now: </strong>
      {items.map(said).join("; ")}. Changing the model cancels {them}.
      {queued && " A queued lesson is built again with the new model."}
      {roadmap && " A roadmap has to be asked for again."}
      {lesson && " A lesson being prepared is made again with the new model when it's next wanted."}
    </p>
  );
}
