import { useEffect, useRef, useState } from "react";
import { latexToAnswer } from "./mathAnswer.ts";

type MathLive = typeof import("mathlive");
type MathField = HTMLElement & { value: string; readOnly: boolean; getValue(format: "latex"): string; focus(): void };

const PREF = "om.mathInput";
const prefersEditor = () => {
  try {
    return localStorage.getItem(PREF) !== "text";
  } catch {
    return true;
  }
};

let loading: Promise<MathLive> | null = null;
/** MathLive is large: load it (and its fonts, bundled, so it works offline) the first time it's needed. */
function loadMathLive(): Promise<MathLive> {
  loading ??= Promise.all([import("mathlive"), import("mathlive/fonts.css")]).then(([ml]) => {
    // Fonts come from the bundled stylesheet; no sounds. Nothing is fetched from a CDN.
    ml.MathfieldElement.fontsDirectory = null;
    ml.MathfieldElement.soundsDirectory = null;
    return ml;
  });
  return loading;
}

/**
 * A math answer: the visual editor (MathLive) by default, or plain typing. Either way the answer is
 * the text the checker reads; with the editor, the learner sees it as "Checked as …".
 */
export function MathAnswer({
  value,
  onChange,
  onEnter,
  placeholder,
  disabled = false,
}: {
  value: string;
  onChange: (text: string) => void;
  onEnter: () => void;
  placeholder: string;
  disabled?: boolean;
}) {
  const [editor, setEditor] = useState(prefersEditor);
  const [failed, setFailed] = useState(false);
  const host = useRef<HTMLDivElement | null>(null);
  const field = useRef<MathField | null>(null);
  const latest = useRef({ onChange, onEnter, value });
  latest.current = { onChange, onEnter, value };

  useEffect(() => {
    if (!editor) return;
    let live = true;
    loadMathLive()
      .then((ml) => {
        if (!live || !host.current) return;
        const mf = new ml.MathfieldElement() as unknown as MathField;
        mf.setAttribute("aria-label", "Your answer (math editor)");
        mf.setAttribute("math-virtual-keyboard-policy", "manual");
        // Start from what's already typed, if anything.
        if (latest.current.value) mf.value = ml.convertAsciiMathToLatex(latest.current.value);
        mf.addEventListener("input", () => latest.current.onChange(latexToAnswer(mf.getValue("latex"), (l) => ml.convertLatexToAsciiMath(l))));
        mf.addEventListener("keydown", (e) => {
          if ((e as KeyboardEvent).key === "Enter") {
            e.preventDefault();
            latest.current.onEnter();
          }
        });
        host.current.replaceChildren(mf);
        field.current = mf;
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      field.current = null;
      host.current?.replaceChildren();
    };
  }, [editor]);

  useEffect(() => {
    if (field.current) field.current.readOnly = disabled;
  }, [disabled, editor]);

  function choose(useEditor: boolean) {
    setEditor(useEditor);
    try {
      localStorage.setItem(PREF, useEditor ? "editor" : "text");
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  }

  const useEditor = editor && !failed;
  return (
    <div className="math-answer">
      {useEditor ? (
        <>
          <div ref={host} className="math-field-host" />
          <p className="hint">
            {value ? (
              <>
                Checked as <code>{value}</code>
              </>
            ) : (
              "Type as you would write it: / for a fraction, ^ for a power, sqrt for a root."
            )}{" "}
            <button type="button" className="link" onClick={() => choose(false)}>Type it instead</button>
          </p>
        </>
      ) : (
        <>
          <input
            value={value}
            spellCheck={false}
            autoComplete="off"
            placeholder={placeholder}
            aria-label="Your answer"
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onEnter();
            }}
          />
          {!failed && (
            <p className="hint">
              <button type="button" className="link" onClick={() => choose(true)}>Use the math editor</button>
            </p>
          )}
        </>
      )}
    </div>
  );
}
