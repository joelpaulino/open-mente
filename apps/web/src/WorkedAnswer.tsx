import { useEffect, useRef, useState } from "react";
import { loadMathLive } from "./MathAnswer.tsx";
import { MathText } from "./MathText.tsx";

type MathField = HTMLElement & { value: string; getValue(format: "latex-expanded"): string; insert(text: string): boolean; focus(): void };

/** Symbols a worked answer in math or science needs and a keyboard doesn't have, each with the name it is read out by. */
export const SYMBOLS: [string, string][] = [
  ["×", "times"],
  ["÷", "divided by"],
  ["·", "dot"],
  ["±", "plus or minus"],
  ["≈", "approximately"],
  ["≠", "not equal"],
  ["≤", "less than or equal"],
  ["≥", "greater than or equal"],
  ["√", "square root"],
  ["²", "squared"],
  ["³", "cubed"],
  ["→", "arrow"],
  ["⇌", "equilibrium arrows"],
  ["°", "degrees"],
  ["Δ", "delta"],
  ["π", "pi"],
  ["α", "alpha"],
  ["β", "beta"],
  ["θ", "theta"],
  ["λ", "lambda"],
  ["μ", "mu"],
  ["Ω", "ohm"],
  ["∞", "infinity"],
];

/** The longest answer the gateway takes. */
const MAX = 6000;

/** `text` with `piece` put in place of what is selected (from `start` to `end`), and where the caret goes after it. */
export function insertAt(text: string, piece: string, start: number, end: number): { text: string; caret: number } {
  const a = Math.max(0, Math.min(start, text.length));
  const b = Math.max(a, Math.min(end, text.length));
  return { text: text.slice(0, a) + piece + text.slice(b), caret: a + piece.length };
}

/**
 * A formula from the editor as it goes into the answer: between "$", with a space on a side where
 * it would otherwise touch text (two formulas back to back, or a digit right after one, are read as
 * something else), and a space after it at the end, where typing goes on. Slots left empty in the
 * editor are left out.
 */
export function formulaPiece(tex: string, before: string, after: string): string {
  const clean = tex.replace(/\\placeholder(\[[^\]]*\])?\{[^{}]*\}/g, "").trim();
  if (!clean) return "";
  return `${before && !/\s$/.test(before) ? " " : ""}$${clean}$${/^\s/.test(after) ? "" : " "}`;
}

/**
 * A worked answer in math or science: the steps in words, as before, with formulas written in a
 * visual editor (fractions, powers, roots, Greek letters; MathLive, as for practice answers) and
 * put into the text between "$", and the symbols a keyboard lacks one click away. Under the box
 * the answer is shown as it reads, formulas drawn. What is graded is the text in the box.
 */
export function WorkedAnswer({ value, onChange, rows, placeholder, label }: { value: string; onChange: (text: string) => void; rows: number; placeholder: string; label: string }) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const field = useRef<MathField | null>(null);
  const [writing, setWriting] = useState(false);
  const [failed, setFailed] = useState(false);
  // Where the caret was in the box when it last had it, and the text it was in: a formula or a symbol goes
  // there, or at the end when the text has since been replaced from outside (a draft from the phone).
  const caret = useRef<{ start: number; end: number; text: string } | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  function put(make: (before: string, after: string) => string) {
    const text = latest.current.value;
    const at = caret.current && caret.current.text === text ? caret.current : { start: text.length, end: text.length };
    const piece = make(text.slice(0, at.start), text.slice(at.end));
    const next = insertAt(text, piece, at.start, at.end);
    if (!piece || next.text.length > MAX) return box.current?.focus();
    latest.current.onChange(next.text);
    caret.current = { start: next.caret, end: next.caret, text: next.text };
    // After the text is in the box: the caret sits after what was put in.
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  }
  const close = () => {
    setWriting(false);
    box.current?.focus();
  };
  const insertFormula = () => {
    // Expanded: the editor's own shorthands (the d of dx, an upright e) written out as the page's renderer reads them.
    const tex = field.current?.getValue("latex-expanded") ?? "";
    setWriting(false);
    put((before, after) => formulaPiece(tex, before, after));
  };
  const insert = useRef(insertFormula);
  insert.current = insertFormula;

  useEffect(() => {
    if (!writing) return;
    let live = true;
    loadMathLive()
      .then((ml) => {
        if (!live || !host.current) return;
        const mf = new ml.MathfieldElement() as unknown as MathField;
        mf.setAttribute("aria-label", "Formula");
        mf.setAttribute("math-virtual-keyboard-policy", "manual");
        // Enter puts the formula in the answer. (Escape is the editor's own key, for backing out of a command.)
        mf.addEventListener("keydown", (e) => {
          if ((e as KeyboardEvent).key === "Enter") {
            e.preventDefault();
            insert.current();
          }
        });
        host.current.replaceChildren(mf);
        field.current = mf;
        mf.focus();
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      field.current = null;
      host.current?.replaceChildren();
      // The editor's on-screen keyboard is its own panel: it goes with the editor.
      (window as unknown as { mathVirtualKeyboard?: { hide(): void } }).mathVirtualKeyboard?.hide();
    };
  }, [writing]);

  const remember = () => {
    if (box.current) caret.current = { start: box.current.selectionStart, end: box.current.selectionEnd, text: box.current.value };
  };
  // A symbol goes into the formula while one is being written, into the answer otherwise.
  const symbol = (s: string) => {
    if (writing && field.current) {
      field.current.insert(s);
      field.current.focus();
    } else put(() => s);
  };
  return (
    <div className="worked-answer">
      {/* For the pointer: with the keyboard, the box comes first (Tab), then Formula; symbols are typed in the editor. */}
      <div className="worked-tools">
        {!failed && (
          <button type="button" className="btn secondary small" aria-expanded={writing} onClick={() => (writing ? close() : setWriting(true))}>
            ∑ Formula
          </button>
        )}
        {SYMBOLS.map(([s, name]) => (
          <button key={s} type="button" className="symbol" tabIndex={-1} aria-label={`Insert ${name}`} title={name} onClick={() => symbol(s)}>
            {s}
          </button>
        ))}
      </div>
      {writing && !failed && (
        <div className="worked-formula">
          <div ref={host} className="math-field-host" />
          <div className="actions">
            <button type="button" className="btn small" onClick={insertFormula}>Insert</button>
            <button type="button" className="btn ghost small" onClick={close}>Cancel</button>
            <span className="hint">Type as you would write it: / for a fraction, ^ for a power, sqrt for a root. Enter puts it in your answer.</span>
          </div>
        </div>
      )}
      <textarea ref={box} rows={rows} value={value} maxLength={MAX} placeholder={placeholder} aria-label={label} onChange={(e) => onChange(e.target.value)} onSelect={remember} onBlur={remember} />
      {value.includes("$") && (
        <div className="worked-preview">
          <span className="hint">As it reads:</span>
          <MathText text={value} />
        </div>
      )}
    </div>
  );
}
