import { useState } from "react";
import * as api from "./api.ts";
import type { Estimate, LessonReport, SessionView } from "./api.ts";
import { ActionCost } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";

/** What the tutor made of a report: the lesson corrected (with what changed), or left as written, and why. */
export function ReportOutcome({ report }: { report: LessonReport }) {
  return (
    <div className="report-outcome">
      <p>
        <strong>{report.edits.length ? "Corrected." : report.verdict === "wrong" ? "The explanation stands as written." : report.missed ? "You're right, but the correction couldn't be placed." : "You're right."}</strong>
      </p>
      <MathText text={report.reason} />
      {report.edits.map((e, i) => (
        <div key={i} className="report-edit">
          <span className="hint">In {e.label}</span>
          {/* As written in the lesson: a piece of a formula doesn't render on its own. */}
          <del>{e.before}</del>
          <ins>{e.after}</ins>
        </div>
      ))}
      {report.edits.length > 0 && !!report.missed && <p className="hint">{report.missed === 1 ? "One more change" : `${report.missed} more changes`} the tutor asked for couldn't be placed.</p>}
      {report.edits.length > 0 && <p className="hint">Flashcards and check questions already made from this explanation aren't changed.</p>}
      {report.verdict === "right" && report.edits.length === 0 && <p className="hint">Preparing the lesson again writes a fresh explanation.</p>}
    </div>
  );
}

/**
 * Report a problem in the lesson (L2, issue #123): by the selected passage, a box for what is wrong
 * with it. The tutor judges the report; it corrects the lesson only if the report is right, and
 * says why either way. ⌘↵ sends, Esc closes.
 */
export function ReportProblem({
  sessionId,
  quote,
  at,
  estimate,
  onDone,
  onClose,
}: {
  sessionId: string;
  quote: string;
  /** Where the selection is on screen. */
  at: { x: number; top: number; bottom: number };
  estimate: Estimate | null | undefined;
  /** The lesson as it is after the report. */
  onDone: (session: SessionView) => void;
  onClose: () => void;
}) {
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<LessonReport | null>(null);
  const ready = problem.trim().length >= 5;

  async function send() {
    if (busy || !ready || report) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.reportLessonProblem(sessionId, quote, problem.trim());
      setReport(r.report);
      onDone(r.session);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const WIDTH = 420;
  const HEIGHT = 300;
  const top = at.bottom + 8 + HEIGHT <= window.innerHeight || at.top - HEIGHT - 8 < 8 ? Math.max(8, Math.min(at.bottom + 8, window.innerHeight - HEIGHT - 8)) : at.top - HEIGHT - 8;
  return (
    <div
      className="highlight-note report-problem panel"
      role="dialog"
      aria-label="Report a problem in this passage"
      style={{ left: Math.max(8, Math.min(at.x - WIDTH / 2, window.innerWidth - WIDTH - 8)), top, width: Math.min(WIDTH, window.innerWidth - 16), maxHeight: window.innerHeight - top - 8 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
      }}
    >
      <figure className="quote-card">
        <blockquote>{quote.length > 260 ? `${quote.slice(0, 260)}…` : quote}</blockquote>
      </figure>
      {report ? (
        <>
          <ReportOutcome report={report} />
          <div className="highlight-note-foot">
            <span />
            <button type="button" className="btn small" autoFocus onClick={onClose}>Done</button>
          </div>
        </>
      ) : (
        <>
          <label className="field">
            <span>What's wrong here?</span>
            <textarea rows={3} autoFocus value={problem} maxLength={600} placeholder="e.g. the dot is in the wrong place in this formula" onChange={(e) => setProblem(e.target.value)} />
          </label>
          <p className="hint">Your tutor checks it. If you're right, the explanation is corrected; if not, it says why the explanation is right as written.</p>
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="highlight-note-foot">
            <ActionCost estimate={estimate} />
            <span className="row-end">
              <button type="button" className="btn ghost small" onClick={onClose}>Cancel</button>
              <button type="button" className="btn small" disabled={busy || !ready} title="⌘↵" onClick={() => void send()}>{busy ? "Checking…" : "Check it"}</button>
            </span>
          </div>
        </>
      )}
    </div>
  );
}
