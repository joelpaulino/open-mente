import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type MutableRefObject, type ReactNode } from "react";
import { CANCEL_TO, cleanFormula, FormulaEditor, type FormulaField } from "./FormulaEditor.tsx";
import { FormulaText, MathText } from "./MathText.tsx";

/**
 * Symbols a worked answer in math or science needs and a keyboard doesn't have, each with the name it is read out
 * by, in groups (T3). The common ones are also on the bar itself; the rest are behind More symbols.
 */
export const SYMBOL_GROUPS: { name: string; symbols: [string, string][] }[] = [
  { name: "Operators", symbols: [["×", "times"], ["÷", "divided by"], ["·", "dot"], ["±", "plus or minus"]] },
  { name: "Relations", symbols: [["≈", "approximately"], ["≠", "not equal"], ["≤", "less than or equal"], ["≥", "greater than or equal"]] },
  { name: "Powers and roots", symbols: [["√", "square root"], ["²", "squared"], ["³", "cubed"]] },
  { name: "Arrows and units", symbols: [["→", "arrow"], ["⇌", "equilibrium arrows"], ["°", "degrees"], ["Ω", "ohm"]] },
  { name: "Greek and constants", symbols: [["π", "pi"], ["Δ", "delta"], ["α", "alpha"], ["β", "beta"], ["θ", "theta"], ["λ", "lambda"], ["μ", "mu"], ["∞", "infinity"]] },
];
/** The symbols on the bar itself, without opening the groups. */
export const COMMON_SYMBOLS = ["×", "÷", "±", "√", "²", "π"];
const NAMES = new Map(SYMBOL_GROUPS.flatMap((g) => g.symbols));

/**
 * Crossing out terms that cancel (T2): each goes into the formula being written, around what is selected in it,
 * or opens the editor with it. [what the editor is given, how the button shows it, its name]
 */
export const CANCELS: [string, string, string][] = [
  ["\\cancel{#0}", "\\cancel{x}", "cancel with a slash"],
  ["\\bcancel{#0}", "\\bcancel{x}", "cancel with a backslash"],
  ["\\xcancel{#0}", "\\xcancel{x}", "cancel with a cross"],
  [CANCEL_TO, "\\cancelto{0}{x}", "cancel to a value"],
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
  const clean = cleanFormula(tex);
  if (!clean) return "";
  return `${before && !/\s$/.test(before) ? " " : ""}$${clean}$${/^\s/.test(after) ? "" : " "}`;
}

/**
 * A worked answer in math or science: the steps in words, as before, with formulas written in a
 * visual editor (fractions, powers, roots, Greek letters; MathLive, as for practice answers) and
 * put into the text between "$", and the symbols a keyboard lacks one click away. Under the box
 * the answer is shown as it reads, formulas drawn. What is graded is the text in the box.
 *
 * Also a tutor's question box, in a math or science chat (`compact`): the same, with the symbols folded away
 * behind a button, since the panel is narrow. `boxRef` gives the box to whoever needs to put the caret in it;
 * `onKeyDown` is the box's own (Enter sends a question); in compact, the box is at the full width with one row under
 * it: the tools at its start and `beside` (the cost and Send) at its end, with the formula being written or the
 * symbols opened between the box and that row; `onWriting` says while a formula is being written (it isn't in the question yet).
 */
export function WorkedAnswer({
  value,
  onChange,
  rows,
  placeholder,
  label,
  compact = false,
  max = MAX,
  boxRef,
  onKeyDown,
  beside,
  onWriting,
  disabled = false,
  above,
}: {
  value: string;
  onChange: (text: string) => void;
  rows: number;
  placeholder: string;
  label: string;
  compact?: boolean;
  max?: number;
  boxRef?: MutableRefObject<HTMLTextAreaElement | null>;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  beside?: ReactNode;
  onWriting?: (writing: boolean) => void;
  /** Read only, with no tools: an exam answer already recorded. */
  disabled?: boolean;
  /** Between the tools and the box: a photo of the work sent from the phone, with what was read from it. */
  above?: ReactNode;
}) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  // The symbol groups (T3): folded away until asked for.
  const [more, setMore] = useState(false);
  const told = useRef(onWriting);
  told.current = onWriting;
  const field = useRef<FormulaField | null>(null);
  const [writing, setWriting] = useState(false);
  // What the editor opens with, when a cancel button opened it.
  const [start, setStart] = useState<string | undefined>(undefined);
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
    if (!piece || next.text.length > max) return box.current?.focus();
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
    setStart(undefined);
    box.current?.focus();
  };

  useEffect(() => {
    told.current?.(writing && !failed);
    return () => told.current?.(false);
  }, [writing, failed]);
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
  // A symbol or cancel button doesn't take the focus when pressed: the formula being written keeps its caret and
  // what is selected in it (a cancel goes around that), and typing goes on there.
  const keepFocus = (e: MouseEvent) => e.preventDefault();
  const cancel = (command: string) => {
    if (writing && field.current) {
      field.current.insert(command);
      field.current.focus();
    } else {
      setStart(command);
      setWriting(true);
    }
  };
  const symbolButton = (s: string, name: string) => (
    <button key={s} type="button" className="symbol" tabIndex={-1} onMouseDown={keepFocus} aria-label={`Insert ${name}`} title={name} onClick={() => symbol(s)}>
      {s}
    </button>
  );
  // For the pointer: with the keyboard, the box comes first (Tab), then Formula; symbols are typed in the editor.
  const tools = (
    <div className="worked-tools">
      {!failed && (
        <button type="button" className="btn secondary small" aria-expanded={writing} onClick={() => (writing ? close() : setWriting(true))}>
          ∑ Formula
        </button>
      )}
      {!compact && COMMON_SYMBOLS.map((s) => symbolButton(s, NAMES.get(s)!))}
      <button
        type="button"
        className={`btn ${compact ? "secondary" : "ghost"} small more-symbols`}
        tabIndex={-1}
        aria-expanded={more}
        onClick={() => {
          setMore(!more);
          box.current?.focus();
        }}
      >
        {compact ? "Ω Symbols" : "More symbols"}
      </button>
    </div>
  );
  // The rest, in groups, under the bar while it is open.
  const panel = more && (
    <div className="symbol-panel" role="group" aria-label="Symbols">
      {SYMBOL_GROUPS.map((g) => (
        <div key={g.name} className="symbol-group">
          <span className="symbol-group-name">{g.name}</span>
          <div className="symbol-row">{g.symbols.map(([s, name]) => symbolButton(s, name))}</div>
        </div>
      ))}
      {!failed && (
        <div className="symbol-group">
          <span className="symbol-group-name">Cancel</span>
          <div className="symbol-row">
            {CANCELS.map(([command, shown, name]) => (
              <button key={command} type="button" className="symbol cancel" tabIndex={-1} onMouseDown={keepFocus} aria-label={`Insert ${name}`} title={name} onClick={() => cancel(command)}>
                <FormulaText text={`$${shown}$`} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
  const editor = writing && !failed && (
    <FormulaEditor
      fieldRef={field}
      start={start}
      onInsert={(tex) => {
        setWriting(false);
        setStart(undefined);
        put((before, after) => formulaPiece(tex, before, after));
      }}
      onCancel={close}
      onFailed={() => setFailed(true)}
    />
  );
  return (
    <div className={`worked-answer ${compact ? "compact" : ""}`}>
      {!compact && !disabled && tools}
      {!compact && !disabled && panel}
      {!compact && !disabled && editor}
      {above}
      <div className="worked-box">
        <textarea
          ref={(el) => {
            box.current = el;
            if (boxRef) boxRef.current = el;
          }}
          rows={rows}
          value={value}
          maxLength={max}
          placeholder={placeholder}
          aria-label={label}
          readOnly={disabled}
          onChange={(e) => onChange(e.target.value)}
          onSelect={remember}
          onBlur={remember}
          onKeyDown={onKeyDown}
        />
        {!compact && beside}
      </div>
      {/* What is being written or picked sits between the question and Send, where it goes into the question. */}
      {compact && panel}
      {compact && editor}
      {compact && (
        <div className="composer-row">
          {tools}
          {beside && <div className="composer-send">{beside}</div>}
        </div>
      )}
      {value.includes("$") && (
        <div className="worked-preview">
          <span className="hint">As it reads:</span>
          <MathText text={value} />
        </div>
      )}
    </div>
  );
}
