import { useEffect, useRef, type ReactNode } from "react";

/**
 * A modal dialog (the browser's own <dialog>: focus stays inside, Escape closes, the page behind is
 * inert). For decisions that deserve a pause, like deleting progress, without taking over the page.
 */
export function Modal({ title, onClose, children, busy = false }: { title: string; onClose: () => void; children: ReactNode; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    const d = ref.current;
    gone.current = false;
    if (d && !d.open) d.showModal();
    return () => {
      gone.current = true;
      d?.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={title}
      onCancel={(e) => {
        // Escape: not while something irreversible is in flight.
        e.preventDefault();
        if (!busy) onClose();
      }}
      // The browser closed it itself (a second Escape can't be held back): the page follows, so what it was doing
      // behind a dialog nobody can see is stopped and the dialog can be opened again.
      onClose={() => {
        if (!gone.current && !ref.current?.open) onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop (the dialog element itself, outside its content) closes it.
        if (e.target === ref.current && !busy) onClose();
      }}
    >
      <div className="modal-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
