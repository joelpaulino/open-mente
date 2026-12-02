import katex from "katex";
import "katex/dist/katex.min.css";
import { Fragment, type ReactNode } from "react";

/**
 * Minimal Markdown + LaTeX for problems and solutions: paragraphs, ``` code blocks, `inline
 * code`, **bold**, and $inline$ / $$display$$ math via KaTeX. Text is never injected as HTML;
 * only KaTeX's own output is.
 */
/**
 * Models sometimes escape every command twice ("\\lim_{x\\to a}" for "\lim_{x\to a}"), which KaTeX
 * reads as line breaks followed by text. Only a formula with no single-backslash command at all is
 * treated as double-escaped: "\\" is also TeX's row break ("x&=1\\y&=2" in aligned or a matrix),
 * and those formulas always have a real command (\begin) to tell them apart.
 */
export function unescapeTex(tex: string): string {
  if (/(^|[^\\])\\[a-zA-Z]/.test(tex)) return tex;
  return tex.replace(/(?<!\\)\\\\(?=[a-zA-Z])/g, "\\");
}

function renderMath(tex: string, display: boolean, key: string): ReactNode {
  const html = katex.renderToString(unescapeTex(tex), { displayMode: display, throwOnError: false, strict: "ignore", trust: false });
  return <span key={key} className={display ? "math-display" : "math-inline"} dangerouslySetInnerHTML={{ __html: html }} />;
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  // $...$ math, `code`, **bold** — in order of appearance.
  // Bold may contain math with a "*" in it ("**Minimize $x^*$**").
  const re = /\$([^$\n]+?)\$|`([^`\n]+)`|\*\*((?:\$[^$\n]+\$|[^*\n])+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${i++}`;
    if (m[1] !== undefined) out.push(renderMath(m[1], false, key));
    else if (m[2] !== undefined) out.push(<code key={key}>{m[2]}</code>);
    // Bold can hold math or code ("**What does $\lim f(x)$ mean?**"): parse inside it too.
    else out.push(<strong key={key}>{inline(m[3]!, key)}</strong>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function MathText({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  // Split out fenced code and display math first; everything else is paragraphs.
  const parts = text.split(/(```[\s\S]*?```|\$\$[\s\S]+?\$\$)/g);
  parts.forEach((part, pi) => {
    if (!part) return;
    if (part.startsWith("```")) {
      const body = part.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "");
      blocks.push(<pre key={`c${pi}`}><code>{body}</code></pre>);
    } else if (part.startsWith("$$")) {
      blocks.push(renderMath(part.slice(2, -2).trim(), true, `d${pi}`));
    } else {
      part
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .forEach((p, j) =>
          blocks.push(
            <p key={`p${pi}-${j}`}>
              {p.split("\n").map((line, k) => (
                <Fragment key={k}>
                  {k > 0 && <br />}
                  {inline(line, `${pi}-${j}-${k}`)}
                </Fragment>
              ))}
            </p>,
          ),
        );
    }
  });
  return <div className={`math-text ${className ?? ""}`}>{blocks}</div>;
}
