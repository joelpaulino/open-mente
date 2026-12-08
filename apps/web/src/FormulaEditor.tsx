import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { loadMathLive } from "./MathAnswer.tsx";

/** The visual math editor's field, as far as the page uses it. */
export type FormulaField = HTMLElement & { getValue(format: "latex-expanded"): string; insert(text: string): boolean; focus(): void };

/** A formula as the editor wrote it, ready to use: slots left empty in the editor are left out. */
export const cleanFormula = (tex: string): string => tex.replace(/\\placeholder(\[[^\]]*\])?\{[^{}]*\}/g, "").trim();

/**
 * Writing one formula in the visual editor (MathLive, as for practice answers): fractions, powers,
 * roots, Greek letters, its own keyboard. **Insert** (or Enter) hands the formula over as TeX, with
 * the editor's shorthands written out as the page's renderer reads them; Cancel closes it. Escape is
 * the editor's own key, for backing out of a command. `fieldRef` gives the field while it is open,
 * for putting a symbol into it. If the editor can't be loaded, `onFailed` is told.
 */
export function FormulaEditor({ onInsert, onCancel, onFailed, fieldRef }: { onInsert: (tex: string) => void; onCancel: () => void; onFailed?: () => void; fieldRef?: MutableRefObject<FormulaField | null> }) {
  const host = useRef<HTMLDivElement | null>(null);
  const field = useRef<FormulaField | null>(null);
  const [ready, setReady] = useState(false);
  const insert = () => onInsert(cleanFormula(field.current?.getValue("latex-expanded") ?? ""));
  const latest = useRef({ insert, onFailed });
  latest.current = { insert, onFailed };

  useEffect(() => {
    let live = true;
    loadMathLive()
      .then((ml) => {
        if (!live || !host.current) return;
        const mf = new ml.MathfieldElement() as unknown as FormulaField;
        mf.setAttribute("aria-label", "Formula");
        mf.setAttribute("math-virtual-keyboard-policy", "manual");
        mf.addEventListener("keydown", (e) => {
          if ((e as KeyboardEvent).key === "Enter") {
            e.preventDefault();
            latest.current.insert();
          }
        });
        host.current.replaceChildren(mf);
        field.current = mf;
        if (fieldRef) fieldRef.current = mf;
        setReady(true);
        mf.focus();
      })
      .catch(() => live && latest.current.onFailed?.());
    return () => {
      live = false;
      field.current = null;
      if (fieldRef) fieldRef.current = null;
      host.current?.replaceChildren();
      // The editor's on-screen keyboard is its own panel: it goes with the editor.
      (window as unknown as { mathVirtualKeyboard?: { hide(): void } }).mathVirtualKeyboard?.hide();
    };
  }, [fieldRef]);

  return (
    <div className="worked-formula">
      <div ref={host} className="math-field-host" />
      <div className="actions">
        <button type="button" className="btn small" disabled={!ready} onClick={insert}>Insert</button>
        <button type="button" className="btn ghost small" onClick={onCancel}>Cancel</button>
        <span className="hint">Type as you would write it: / for a fraction, ^ for a power, sqrt for a root. Enter puts it in.</span>
      </div>
    </div>
  );
}
