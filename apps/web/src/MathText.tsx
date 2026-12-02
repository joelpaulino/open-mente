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
  // Then *italic* (not a lone star: it needs text right inside both stars).
  const re = /\$([^$\n]+?)\$|`([^`\n]+)`|\*\*((?:\$[^$\n]+\$|[^*\n])+?)\*\*|\*(?=\S)((?:\$[^$\n]+\$|[^*\n])+?)(?<=\S)\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${i++}`;
    if (m[1] !== undefined) out.push(renderMath(m[1], false, key));
    else if (m[2] !== undefined) out.push(<code key={key}>{m[2]}</code>);
    // Bold can hold math or code ("**What does $\lim f(x)$ mean?**"): parse inside it too.
    else if (m[3] !== undefined) out.push(<strong key={key}>{inline(m[3], key)}</strong>);
    else out.push(<em key={key}>{inline(m[4]!, key)}</em>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A Markdown table's separator row: |---|:--:|---| */
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** A table row's cells. A "|" inside $math$ or `code` is part of the cell (|x| in a formula). */
export function tableCells(row: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let inside: "$" | "`" | null = null;
  const t = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (ch === "\\" && i + 1 < t.length) {
      // An escaped pipe is a pipe; any other escape stays as written.
      cell += t[i + 1] === "|" ? "|" : ch + t[i + 1];
      i++;
    } else if (inside) {
      cell += ch;
      if (ch === inside) inside = null;
    } else if (ch === "$" || ch === "`") {
      inside = ch;
      cell += ch;
    } else if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/** A paragraph's lines as runs of plain lines and tables (a header row, a separator row, then rows). */
const NUMBERED = /^\s*\d{1,3}[.)]\s+(.*)$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
type Segment = { table: string[][] } | { lines: string[] } | { list: "ol" | "ul"; items: string[][] };

function segments(lines: string[]): Segment[] {
  const out: Segment[] = [];
  let plain: string[] = [];
  const flush = () => {
    if (plain.length) out.push({ lines: plain });
    plain = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const rows = [tableCells(lines[i]!)];
      let j = i + 2;
      while (j < lines.length && lines[j]!.includes("|")) rows.push(tableCells(lines[j++]!));
      flush();
      out.push({ table: rows });
      i = j - 1;
    } else if (NUMBERED.test(lines[i]!) || BULLET.test(lines[i]!)) {
      // A list: each item is its marker line plus the lines that continue it.
      const kind = NUMBERED.test(lines[i]!) ? "ol" : "ul";
      const marker = kind === "ol" ? NUMBERED : BULLET;
      const items: string[][] = [];
      let j = i;
      for (; j < lines.length; j++) {
        const m = marker.exec(lines[j]!);
        if (m) items.push([m[1]!]);
        else if ((kind === "ol" ? BULLET : NUMBERED).test(lines[j]!) || (lines[j]!.includes("|") && j + 1 < lines.length && TABLE_RULE.test(lines[j + 1]!))) break;
        else items.at(-1)!.push(lines[j]!.trim());
      }
      flush();
      out.push({ list: kind, items });
      i = j - 1;
    } else plain.push(lines[i]!);
  }
  flush();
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
          segments(p.split("\n")).forEach((seg, si) => {
            const key = `p${pi}-${j}-${si}`;
            if ("table" in seg) {
              const [head, ...rows] = seg.table;
              blocks.push(
                <div key={key} className="md-table-wrap">
                  <table className="md-table">
                    <thead>
                      <tr>{head!.map((c, ci) => <th key={ci}>{inline(c, `${key}-h${ci}`)}</th>)}</tr>
                    </thead>
                    <tbody>
                      {rows.map((r, ri) => (
                        <tr key={ri}>{head!.map((_, ci) => <td key={ci}>{inline(r[ci] ?? "", `${key}-${ri}-${ci}`)}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>,
              );
            } else if ("list" in seg) {
              const List = seg.list;
              blocks.push(
                <List key={key} className="md-list">
                  {seg.items.map((item, ii) => (
                    <li key={ii}>
                      {item.map((line, k) => (
                        <Fragment key={k}>
                          {k > 0 && <br />}
                          {inline(line, `${key}-${ii}-${k}`)}
                        </Fragment>
                      ))}
                    </li>
                  ))}
                </List>,
              );
            } else {
              blocks.push(
                <p key={key}>
                  {seg.lines.map((line, k) => (
                    <Fragment key={k}>
                      {k > 0 && <br />}
                      {inline(line, `${key}-${k}`)}
                    </Fragment>
                  ))}
                </p>,
              );
            }
          }),
        );
    }
  });
  return <div className={`math-text ${className ?? ""}`}>{blocks}</div>;
}
