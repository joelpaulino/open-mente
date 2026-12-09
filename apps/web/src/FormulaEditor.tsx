import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { loadMathLive } from "./MathAnswer.tsx";
import { braced } from "./mathAnswer.ts";

/** The visual math editor's field, as far as the page uses it. */
export type FormulaField = HTMLElement & { getValue(format: "latex-expanded"): string; insert(text: string): boolean; focus(): void };

/** How the editor shows "cancels to" (T2): it has no \cancelto of its own, so a struck term with an arrow and the value raised. */
export const CANCEL_TO = "\\enclose{updiagonalarrow}{#0}^{#?}";

/**
 * The editor's stand-in for \cancelto, as it writes it back (`\enclose{updiagonalarrow …}[…]{x}^{0}`), written as
 * the page's renderer reads it: \cancelto{0}{x}, or \cancel{x} with no value.
 */
export function cancelTo(tex: string): string {
  const head = /\\enclose\{updiagonalarrow[^{}]*\}(\[[^\]]*\])?/g;
  let out = "";
  let from = 0;
  for (let m = head.exec(tex); m; m = head.exec(tex)) {
    const term = braced(tex, m.index + m[0].length);
    if (!term) continue;
    // What follows a ^ or _ (MathLive writes the subscript first): in braces, or one character or command.
    const script = (at: number) => {
      const v = braced(tex, at);
      if (v) return { text: v.inner, end: v.end };
      const one = /^\s*(\\[A-Za-z]+|\S)/.exec(tex.slice(at));
      return { text: one?.[1] ?? "", end: at + (one?.[0].length ?? 0) };
    };
    let end = term.end;
    // A subscript on the struck term stays on it: \cancelto{0}{x_{1}}.
    let sub = "";
    if (tex[end] === "_") {
      const s = script(end + 1);
      sub = `_{${s.text}}`;
      end = s.end;
    }
    let to = "";
    if (tex[end] === "^") {
      const v = script(end + 1);
      to = v.text;
      end = v.end;
    }
    const inner = cancelTo(term.inner) + sub;
    out += tex.slice(from, m.index) + (to.trim() ? `\\cancelto{${to}}{${inner}}` : `\\cancel{${inner}}`);
    from = end;
    head.lastIndex = end;
  }
  return out + tex.slice(from);
}

/** A formula as the editor wrote it, ready to use: slots left empty in the editor are left out. */
export const cleanFormula = (tex: string): string => cancelTo(tex.replace(/\\placeholder(\[[^\]]*\])?\{[^{}]*\}/g, "")).trim();

/**
 * Writing one formula in the visual editor (MathLive, as for practice answers): fractions, powers,
 * roots, Greek letters, its own keyboard. **Insert** (or Enter) hands the formula over as TeX, with
 * the editor's shorthands written out as the page's renderer reads them; Cancel closes it. Escape is
 * the editor's own key, for backing out of a command. `fieldRef` gives the field while it is open,
 * for putting a symbol into it. If the editor can't be loaded, `onFailed` is told.
 */
export function FormulaEditor({ onInsert, onCancel, onFailed, fieldRef, start }: { onInsert: (tex: string) => void; onCancel: () => void; onFailed?: () => void; fieldRef?: MutableRefObject<FormulaField | null>; /** What the editor opens with (a command, as `insert` takes it). */ start?: string }) {
  const host = useRef<HTMLDivElement | null>(null);
  const field = useRef<FormulaField | null>(null);
  const [ready, setReady] = useState(false);
  const insert = () => onInsert(cleanFormula(field.current?.getValue("latex-expanded") ?? ""));
  const latest = useRef({ insert, onFailed, start });
  latest.current = { insert, onFailed, start };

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
        if (latest.current.start) mf.insert(latest.current.start);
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
