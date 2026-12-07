import { useEffect, useRef, useState } from "react";
import { loadMathLive } from "./MathAnswer.tsx";
import { MathText } from "./MathText.tsx";

type MathField = HTMLElement & { value: string; getValue(format: "latex"): string; focus(): void };

/** Symbols a worked answer in math or science needs and a keyboard doesn't have: put in as they are. */
export const SYMBOLS = ["×", "÷", "±", "≈", "≠", "≤", "≥", "→", "⇌", "°", "Δ", "π", "μ", "θ", "λ", "Ω", "∞"];

/** `text` with `piece` put in place of what is selected (from `start` to `end`), and where the caret goes after it. */
export function insertAt(text: string, piece: string, start: number, end: number): { text: string; caret: number } {
  const a = Math.max(0, Math.min(start, text.length));
  const b = Math.max(a, Math.min(end, text.length));
  return { text: text.slice(0, a) + piece + text.slice(b), caret: a + piece.length };
}

/**
 * A worked answer in math or science: the steps in words, as before, with formulas written in a
 * visual editor (fractions, powers, roots, Greek letters; MathLive, as for practice answers) and
 * put into the text between "$", and the symbols a keyboard lacks one click away. Under the box
 * the answer is shown as it reads, formulas drawn. What is graded is the text in the box.
 */
export function WorkedAnswer({ value, onChange, rows, placeholder, label, disabled = false }: { value: string; onChange: (text: string) => void; rows: number; placeholder: string; label: string; disabled?: boolean }) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const field = useRef<MathField | null>(null);
  const [writing, setWriting] = useState(false);
  const [failed, setFailed] = useState(false);
  // Where the caret was in the box when it last had it: a formula or a symbol goes there.
  const caret = useRef<{ start: number; end: number } | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  function put(piece: string) {
    const at = caret.current ?? { start: latest.current.value.length, end: latest.current.value.length };
    const next = insertAt(latest.current.value, piece, at.start, at.end);
    latest.current.onChange(next.text);
    caret.current = { start: next.caret, end: next.caret };
    // After the text is in the box: the caret sits after what was put in.
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  }
  const insertFormula = () => {
    const tex = field.current?.getValue("latex").trim() ?? "";
    setWriting(false);
    if (tex) put(`$${tex}$`);
    else box.current?.focus();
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
        mf.addEventListener("keydown", (e) => {
          const key = (e as KeyboardEvent).key;
          if (key === "Enter") {
            e.preventDefault();
            insert.current();
          } else if (key === "Escape") {
            e.preventDefault();
            setWriting(false);
            box.current?.focus();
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
    };
  }, [writing]);

  const remember = () => {
    if (box.current) caret.current = { start: box.current.selectionStart, end: box.current.selectionEnd };
  };
  return (
    <div className="worked-answer">
      {!disabled && (
        <div className="worked-tools" role="toolbar" aria-label="Formulas and symbols">
          {!failed && (
            <button type="button" className="btn secondary small" aria-expanded={writing} onClick={() => setWriting(!writing)}>
              ∑ Formula
            </button>
          )}
          {SYMBOLS.map((s) => (
            <button key={s} type="button" className="symbol" aria-label={`Insert ${s}`} onClick={() => put(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      {writing && !failed && (
        <div className="worked-formula">
          <div ref={host} className="math-field-host" />
          <div className="actions">
            <button type="button" className="btn small" onClick={insertFormula}>Insert</button>
            <button type="button" className="btn ghost small" onClick={() => setWriting(false)}>Cancel</button>
            <span className="hint">Type as you would write it: / for a fraction, ^ for a power, sqrt for a root. Enter puts it in your answer.</span>
          </div>
        </div>
      )}
      <textarea ref={box} rows={rows} value={value} maxLength={6000} placeholder={placeholder} aria-label={label} disabled={disabled} onChange={(e) => onChange(e.target.value)} onSelect={remember} onBlur={remember} />
      {value.includes("$") && (
        <div className="worked-preview" aria-label="Your answer as it reads">
          <span className="hint">As it reads:</span>
          <MathText text={value} />
        </div>
      )}
    </div>
  );
}
