import { useState, type ReactNode } from "react";

/**
 * A button that asks before it acts, in the page itself: the first press shows the question with
 * "yes" and Cancel in its place (Escape cancels too). Give it a `key` when what it acts on can
 * change under it, so a question asked about one thing is never answered for another. The desktop app's web view shows no browser dialogs
 * (`window.confirm` answers "no" without asking), so a confirmation can't be left to one.
 */
export function ConfirmButton({
  className,
  children,
  ask,
  yes,
  onConfirm,
  disabled = false,
  skip = false,
  label,
}: {
  className: string;
  children: ReactNode;
  /** The question, in a few words. */
  ask: string;
  /** What the confirming button says: the action, not "OK". */
  yes: string;
  onConfirm: () => void;
  disabled?: boolean;
  /** Nothing to lose this time: act on the first press. */
  skip?: boolean;
  /** The button's accessible name, when its text alone doesn't say what it acts on. */
  label?: string;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={className} disabled={disabled} {...(label ? { "aria-label": label } : {})} onClick={() => (skip ? onConfirm() : setAsking(true))}>
        {children}
      </button>
    );
  }
  return (
    <span className="confirm-inline" role="alertdialog" aria-label={ask} onKeyDown={(e) => {
        // Backs out of the question only: inside a dialog, Escape would close the dialog too.
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        setAsking(false);
      }}>
      <span>{ask}</span>
      <button
        type="button"
        className="btn danger small"
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {yes}
      </button>
      {/* Focus lands on Cancel: a second press of Enter after the first doesn't carry out something that can't be undone. */}
      <button type="button" className="btn ghost small" autoFocus onClick={() => setAsking(false)}>Cancel</button>
    </span>
  );
}
