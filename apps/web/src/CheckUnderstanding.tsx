import { useState } from "react";
import * as api from "./api.ts";
import type { Estimate, SpaceMessage } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";

/**
 * Check my understanding (RN2b): explain a tutor reply back in your own words and have that
 * checked against what the reply said. Optional, and practice only: a good explanation is kept in
 * the space's notebook as yours; nothing else is recorded.
 */
export function CheckUnderstanding({
  slug,
  message,
  estimate,
  onChecked,
  onClose,
}: {
  slug: string;
  message: SpaceMessage;
  estimate: Estimate | null | undefined;
  /** The reply as it is with the check on it. */
  onChecked: (message: SpaceMessage) => void;
  onClose: () => void;
}) {
  const check = message.check;
  const [text, setText] = useState("");
  // With a check already made, its result shows until you choose to try again.
  const [again, setAgain] = useState(!check);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = text.trim().length >= 20;

  async function send() {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      onChecked(await api.checkSpaceUnderstanding(slug, message.id, text.trim()));
      setAgain(false);
      setText("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tutor-check">
      {check && !again ? (
        <>
          <p>
            <strong>{Math.round(check.score * 100)}%</strong> {check.kept ? "· kept in your notebook as your explanation" : check.noteId !== null ? "· not kept: your earlier explanation is still in your notebook" : "· not kept: explain it again when you're ready"}
          </p>
          <blockquote>{check.explanation}</blockquote>
          <MathText text={check.feedback} />
          <div className="tutor-ask-row">
            <button type="button" className="link" onClick={() => setAgain(true)}>Explain it again</button>
            <button type="button" className="link" onClick={onClose}>Close</button>
          </div>
        </>
      ) : (
        <>
          <label className="field">
            <span>Explain it back in your own words</span>
            <textarea
              rows={3}
              autoFocus
              value={text}
              maxLength={4000}
              placeholder="As you'd tell someone who hasn't read it"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
              }}
            />
          </label>
          <p className="hint">Practice only: it is checked against what your tutor said. A good one is kept in this space's notebook as yours.</p>
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="tutor-ask-row">
            {estimate && <CostHint estimate={estimate} per="check" />}
            <span className="row-end">
              <button type="button" className="btn ghost small" onClick={() => (check ? setAgain(false) : onClose())}>Cancel</button>
              <button type="button" className="btn small" disabled={busy || !ready} title="⌘↵" onClick={() => void send()}>{busy ? "Checking…" : "Check it"}</button>
            </span>
          </div>
        </>
      )}
    </div>
  );
}
