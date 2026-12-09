import katex from "katex";
import "katex/dist/katex.min.css";
import { Fragment, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { closesAt, mathEnd, mathParts, plainDollars } from "./inlineMath.ts";
import { VectorDiagram } from "./VectorDiagram.tsx";

// A graph a tutor wrote into its text: the reader of formulas and the plotting library are loaded when one is first shown.
const GraphFigure = lazy(() => import("./GraphFigure.tsx"));
import { parseVectors } from "./vectors.ts";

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

/**
 * A formula set on its own line, without the sentence's punctuation (#123): "… = a_1b_1 + a_2b_2." or
 * a matrix followed by "." shows a dot that reads as one more operator. A full stop, comma or
 * semicolon at the very end is the sentence's, not the formula's, and is left out. A dot that is
 * part of the formula stays: "\right.", an ellipsis typed as dots, the comma of "\,".
 */
export function displayTex(tex: string): string {
  const end = /[.,;]\s*$/.exec(tex);
  if (!end) return tex;
  const head = tex.slice(0, end.index);
  // "\," and "\;" are spacing commands, not punctuation (an odd number of backslashes before it).
  if (/\\*$/.exec(head)![0].length % 2 === 1) return tex;
  // A dot that is part of the formula: an ellipsis typed as dots, or the empty delimiter of "\right." and "\bigr.".
  if (tex[end.index] === "." && /(\.|\\(right|[bB]igg?[lrm]?))\s*$/.test(head)) return tex;
  return head.trimEnd();
}

/**
 * Commands KaTeX lacks. \cancelto (T2): the term struck through, the stroke going on into an arrow that points to
 * the value. A fresh copy for each formula: a \gdef in one formula can't change how the next is drawn.
 */
const MACROS: Record<string, string> = { "\\cancelto": "{\\cancel{#2}}^{\\!\\!\\nearrow\\, #1}" };
export const katexMacros = () => ({ ...MACROS });

const texHtml = (tex: string, display: boolean) => katex.renderToString(display ? displayTex(unescapeTex(tex)) : unescapeTex(tex), { displayMode: display, throwOnError: false, strict: "ignore", trust: false, macros: katexMacros() });

function renderMath(tex: string, display: boolean, key: string): ReactNode {
  const html = texHtml(tex, display);
  return <span key={key} className={display ? "math-display" : "math-inline"} dangerouslySetInnerHTML={{ __html: html }} />;
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  // $...$ math, `code`, **bold** — in order of appearance.
  // Bold may contain math with a "*" in it ("**Minimize $x^*$**"), and italics ("**Step 3 (to see *why*):**"): a
  // single star inside it is not its end.
  // Then *italic* (not a lone star: it needs text right inside both stars).
  // Which "$" opens a formula and which is a price is `mathEnd`'s to say.
  // (Each way of taking a character inside bold or italics is the only way for that character: a "$…$" pair, a "$"
  // with no partner on the line, a lone star, anything else. So a run that never closes, as while a reply is still
  // arriving, is given up in one pass; with overlapping ways it took twice as long for every formula on the line.)
  const re = /(\$)|`([^`\n]+)`|\*\*((?:\$[^$\n]*\$|\$(?![^$\n]*\$)|\*(?!\*)|[^*$\n])+?)\*\*|\*(?=\S)((?:\$[^$\n]*\$|\$(?![^$\n]*\$)|[^*$\n])*?[^\s*])\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    // "x**2" and "(x - 1)**2" are powers as a program writes them, not the start of bold: two stars with a letter,
    // digit or closing bracket right before them and no space after.
    if (m[3] !== undefined && /[\p{L}\p{N})\]]/u.test(text[m.index - 1] ?? "") && /\S/.test(text[m.index + 2] ?? "")) {
      re.lastIndex = m.index + 2;
      continue;
    }
    // "2*x*y" and "f*g*h" are products, not italics: a star touching a letter or digit on its outer side stays a star.
    if (m[4] !== undefined && (/[\p{L}\p{N}]/u.test(text[m.index - 1] ?? "") || /[\p{L}\p{N}]/u.test(text[re.lastIndex] ?? ""))) {
      re.lastIndex = m.index + 1;
      continue;
    }
    const end = m[1] !== undefined ? mathEnd(text, m.index) : -1;
    if (m[1] !== undefined && end < 0) continue;
    if (m.index > last) out.push(plainDollars(text.slice(last, m.index)));
    const key = `${keyBase}-${i++}`;
    if (m[1] !== undefined) {
      // Punctuation right after a formula stays on its line: a full stop alone at the start of the next line reads as a
      // stray mark ("…for any real n" / "."). Closing brackets and quotes go with it.
      // (A space a writer left before the full stop, "$n$ .", is not shown.)
      // (A mark set off by a space, "$x$ .", is taken only where it ends something: "$x$ : $y$" is a ratio.)
      const after = /^(?:[ \t]+[.,;!?](?=[ \t]*$|[ \t]+[^\s.]|[)\]}”’"'])|[.,;:!?](?![.\d])|[)\]}”’"'])+/.exec(text.slice(end + 1))?.[0] ?? "";
      const tex = text.slice(m.index + 1, end);
      const marks = after.replace(/[ \t]+/g, "");
      // A formula of one piece can't wrap, so it and its marks are simply kept on one line. A longer one wraps
      // between its pieces (after "=" or "+"), and must go on doing so: there the marks are set as the end of the
      // formula's last piece, which no engine breaks (a line-wide "nowrap" would push the whole formula off the page).
      const wraps = marks !== "" && texHtml(tex, false).split('class="katex-base"').length > 2;
      const tail = wraps && !/[\^_\\]\s*$/.test(tex) ? (/^[.,;!?]+/.exec(marks)?.[0] ?? "") : "";
      if (!marks) out.push(renderMath(tex, false, key));
      else if (!wraps) out.push(<span key={`${key}k`} className="math-keep">{renderMath(tex, false, key)}{marks}</span>);
      else out.push(renderMath(tex + tail, false, key), marks.slice(tail.length));
      re.lastIndex = end + 1 + after.length;
    } else if (m[2] !== undefined) out.push(<code key={key}>{m[2]}</code>);
    else {
      // Bold can hold math or code ("**What does $\lim f(x)$ mean?**"): parse inside it too. The pattern lets a run
      // go on past its closing stars when a "$" follows ("**Sale: $5** and **only $6**"): it ends at the first
      // stars that aren't inside a formula.
      const mark = m[3] !== undefined ? "**" : "*";
      const whole = m[3] ?? m[4]!;
      const cut = closesAt(whole, mark);
      const inner = cut < 0 ? whole : whole.slice(0, cut);
      if (cut >= 0) re.lastIndex = m.index + mark.length + cut + mark.length;
      // Bold that ends in italics ("**Step *one***", "***both***") ends in three stars: the pattern stops at the first
      // two, a star short. With an italic still open inside it and a star waiting after it, that star is its end.
      if (mark === "**" && cut < 0 && (whole.match(/\*/g) ?? []).length % 2 === 1 && text[re.lastIndex] === "*") {
        re.lastIndex++;
        out.push(<strong key={key}>{inline(`${whole}*`, key)}</strong>);
      } else out.push(m[3] !== undefined ? <strong key={key}>{inline(inner, key)}</strong> : <em key={key}>{inline(inner, key)}</em>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(plainDollars(text.slice(last)));
  return out;
}

/** A Markdown table's separator row: |---|:--:|---| */
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** Is `rule` the separator row for `header`? It needs a pipe (a bare "---" is a rule, not a table) and as many columns. */
const separates = (header: string, rule: string) => rule.includes("|") && TABLE_RULE.test(rule) && tableCells(rule).length === tableCells(header).length && tableCells(header).length >= 2;

/** A table row's cells. A "|" inside $math$ or `code` is part of the cell (|x| in a formula); a price's "$" opens nothing. */
export function tableCells(row: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let code = false;
  const t = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    const end = ch === "$" && !code ? mathEnd(t, i) : -1;
    if (ch === "\\" && i + 1 < t.length) {
      // An escaped pipe is a pipe; any other escape stays as written.
      cell += t[i + 1] === "|" ? "|" : ch + t[i + 1];
      i++;
    } else if (end >= 0) {
      // (An escaped pipe is a pipe inside a formula too, as it always was here.)
      cell += t.slice(i, end + 1).replace(/\\\|/g, "|");
      i = end;
    } else if (ch === "|" && !code) {
      cells.push(cell.trim());
      cell = "";
    } else {
      if (ch === "`") code = !code;
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

/** A paragraph's lines as runs of plain lines and tables (a header row, a separator row, then rows). */
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
/** "- 3x = 6", "- 5", "- x = 2": a minus sign in front of maths, not a bullet. */
const MATHS = /^(?:[\d.(+\-]|\S{1,8}\s*[=<>≤≥≠])/;
const bullet = (line: string) => {
  const m = BULLET.exec(line);
  return m && !(line.trimStart().startsWith("-") && MATHS.test(m[1]!)) ? m[1]! : null;
};
/** "## A heading": one to six hashes, a space, the words (hashes closing it are left out). */
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
/** "# of students = 30" is a count, not a heading: one hash before "of …" or before an equation is left as written. */
const COUNT = /^(?:of\b|[^=]*=)/;
/** A line of three or more dashes or stars and nothing else: a rule across the text. (Underscores are a blank to fill in.) */
const RULE = /^\s{0,3}([-*])(?:\s*\1){2,}\s*$/;
type Segment = { table: string[][] } | { lines: string[] } | { list: "ol" | "ul"; start: number; items: string[][] } | { heading: string; level: number } | { rule: true };

function segments(lines: string[]): Segment[] {
  const out: Segment[] = [];
  let plain: string[] = [];
  const flush = () => {
    if (plain.length) out.push({ lines: plain });
    plain = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const numbered = NUMBERED.exec(line);
    const heading = HEADING.exec(line);
    if (heading && heading[2] && !(heading[1] === "#" && COUNT.test(heading[2]))) {
      flush();
      out.push({ heading: heading[2], level: heading[1]!.length });
    } else if (RULE.test(line)) {
      flush();
      out.push({ rule: true });
    } else if (line.includes("|") && i + 1 < lines.length && separates(line, lines[i + 1]!)) {
      const piped = line.trimStart().startsWith("|");
      const rows = [tableCells(line)];
      let j = i + 2;
      // Rows look like the header: with a leading pipe if it had one ("Note: |x| is…" isn't a row).
      while (j < lines.length && lines[j]!.includes("|") && (!piped || lines[j]!.trimStart().startsWith("|"))) rows.push(tableCells(lines[j++]!));
      flush();
      out.push({ table: rows });
      i = j - 1;
    } else if (bullet(line) !== null || (numbered && (Number(numbered[1]) === 1 || i === 0))) {
      // A list. A numbered one starts at 1 (or opens the paragraph): "…x =\n2. Then…" is a wrapped sentence.
      const kind = numbered && bullet(line) === null ? "ol" : "ul";
      const items: string[][] = [];
      let j = i;
      for (; j < lines.length; j++) {
        const item = kind === "ol" ? (NUMBERED.exec(lines[j]!)?.[2] ?? null) : bullet(lines[j]!);
        if (item !== null) items.push([item]);
        // Only an indented line continues an item; anything else ends the list.
        else if (/^\s+\S/.test(lines[j]!) && items.length) items[items.length - 1]!.push(lines[j]!.trim());
        else break;
      }
      flush();
      out.push({ list: kind, start: kind === "ol" ? Number(numbered![1]) : 1, items });
      i = j - 1;
    } else plain.push(line);
  }
  flush();
  return out;
}

/**
 * A passage someone selected, shown as they selected it, with its formulas drawn: a quote on a note's card, by a
 * highlight, in a report. Only the formulas are read ("$…$", and "$$…$$" on a line of its own); everything else is
 * the passage's own characters, spaces and line breaks included (the element it is put in keeps them). A quote may
 * be code, or a page from the web, where a star or a hash is just that, so it isn't read as Markdown.
 */
export function FormulaText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\$\$[^$]+\$\$)/g).flatMap((part, i) =>
        /^\$\$[^$]+\$\$$/.test(part)
          ? [renderMath(part.slice(2, -2).trim(), true, `d${i}`)]
          : mathParts(part).map((p, k) => ("tex" in p ? renderMath(p.tex, false, `m${i}-${k}`) : <Fragment key={`t${i}-${k}`}>{p.text}</Fragment>)),
      )}
    </>
  );
}

/** A run of text within a line: bold, code and formulas between $…$, with no paragraph of its own. */
export function InlineText({ text }: { text: string }) {
  return <>{inline(text, "i")}</>;
}

/**
 * Drawings made by code (LR4): the lines of a draw block (a name and numbers, like "ten-frame 7") are drawn by the
 * gateway and shown as pictures. A line that isn't a drawing shows nothing. `before`: the text's earlier draw
 * blocks, which count toward its four drawings. Where the gateway can't be asked (the phone), the block is shown
 * as its text.
 */
function Drawings({ block, before }: { block: string; before: string }) {
  const [drawn, setDrawn] = useState<{ svg: string; width: number; height: number; alt: string }[] | "failed">([]);
  useEffect(() => {
    let stale = false;
    setDrawn([]);
    // (A block too long for a request's address holds no drawing worth asking for: a line is at most 420 characters.)
    if (block.length + before.length > 6000) return setDrawn("failed");
    fetch(`/api/drawings?block=${encodeURIComponent(block)}&before=${encodeURIComponent(before)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ drawings: Exclude<typeof drawn, "failed"> }>) : Promise.reject(new Error(String(r.status)))))
      .then((r) => !stale && setDrawn(r.drawings))
      .catch(() => !stale && setDrawn("failed"));
    return () => {
      stale = true;
    };
  }, [block, before]);
  if (drawn === "failed") return <pre><code>{block}</code></pre>;
  return (
    <>
      {drawn.map((d, i) => (
        <img key={i} className="drawing" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(d.svg)}`} width={d.width} height={d.height} alt={d.alt} />
      ))}
    </>
  );
}

export function MathText({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  const drawBlocks: string[] = [];
  // Split out fenced code and display math first; everything else is paragraphs.
  const parts = text.split(/(```[\s\S]*?```|\$\$[\s\S]+?\$\$)/g);
  parts.forEach((part, pi) => {
    if (!part) return;
    if (part.startsWith("```")) {
      const body = part.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "");
      // A block of vectors is drawn (X2); one with nothing to draw in it is shown as written.
      const vectors = /^```vectors?\b/i.test(part) ? parseVectors(body) : null;
      if (/^```graph[ \t]*\n/i.test(part)) {
        // Functions to graph: drawn on one set of axes; shown as written until the drawing is ready, and if there is nothing to draw.
        const written = <pre key={`g${pi}`}><code>{body}</code></pre>;
        blocks.push(
          <Suspense key={`g${pi}`} fallback={written}>
            <GraphFigure key={body} block={body} />
          </Suspense>,
        );
      } else if (/^```draw[ \t]*\n/i.test(part)) {
        blocks.push(<Drawings key={`w${pi}`} block={body.trim()} before={drawBlocks.join("\n")} />);
        drawBlocks.push(body.trim());
      } else blocks.push(vectors ? <VectorDiagram key={`v${pi}`} spec={vectors} /> : <pre key={`c${pi}`}><code>{body}</code></pre>);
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
              const [first, ...rows] = seg.table;
              // As wide as the widest row, so no cell is dropped.
              const width = Math.max(...seg.table.map((r) => r.length));
              const head = Array.from({ length: width }, (_, ci) => first![ci] ?? "");
              blocks.push(
                <div key={key} className="md-table-wrap">
                  <table className="md-table">
                    <thead>
                      <tr>{head.map((c, ci) => <th key={ci}>{inline(c, `${key}-h${ci}`)}</th>)}</tr>
                    </thead>
                    <tbody>
                      {rows.map((r, ri) => (
                        <tr key={ri}>{head.map((_, ci) => <td key={ci}>{inline(r[ci] ?? "", `${key}-${ri}-${ci}`)}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>,
              );
            } else if ("heading" in seg) {
              // A heading inside a text: one size up for the first two levels, bold for the rest. (Not the page's own
              // headings: a reply or a lesson's section is read under those.)
              blocks.push(<p key={key} className={seg.level <= 2 ? "md-heading major" : "md-heading"} role="heading" aria-level={Math.min(6, seg.level + 3)}>{inline(seg.heading, key)}</p>);
            } else if ("rule" in seg) {
              blocks.push(<hr key={key} className="md-rule" />);
            } else if ("list" in seg) {
              const List = seg.list;
              blocks.push(
                <List key={key} className="md-list" {...(seg.list === "ol" && seg.start !== 1 ? { start: seg.start } : {})}>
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
