import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import * as api from "./api.ts";
import type { PhoneDraft as Draft, PhoneLink as Link } from "./api.ts";

/** What the phone has sent for this lesson, by the answer box each draft belongs to. */
const Drafts = createContext<ReadonlyMap<string, Draft>>(new Map());

/**
 * Beside an answer box: the answer typed on the phone for that question (PH1), with a button to put
 * it in the box. It is a draft: nothing is graded until the learner submits it here.
 */
export function PhoneDraft({ k, current, onUse }: { k: string; /** What the box holds now. */ current: string; onUse: (text: string) => void }) {
  const draft = useContext(Drafts).get(k);
  if (!draft || draft.text === current) return null;
  return (
    <div className="phone-draft" role="status">
      <span className="hint">From your phone, {new Date(draft.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
      <blockquote>{draft.text.length > 400 ? `${draft.text.slice(0, 400)}…` : draft.text}</blockquote>
      <button type="button" className="btn secondary small" onClick={() => onUse(draft.text)}>{current.trim() ? "Replace my answer with it" : "Use it"}</button>
    </div>
  );
}

/** The QR code: dark squares on white whatever the theme, with the quiet border scanners need. */
function Qr({ modules }: { modules: boolean[][] }) {
  const n = modules.length;
  const path = modules.flatMap((row, r) => row.flatMap((dark, c) => (dark ? [`M${c + 4} ${r + 4}h1v1h-1z`] : []))).join("");
  return (
    <svg className="phone-qr" viewBox={`0 0 ${n + 8} ${n + 8}`} role="img" aria-label="QR code to open this lesson's questions on your phone" shapeRendering="crispEdges">
      <rect width={n + 8} height={n + 8} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/**
 * Answer on my phone (PH1, D78): a button in a lesson that opens a link for this lesson's
 * questions and shows its QR code. While the link is open, what the phone sends is read every
 * couple of seconds and offered beside each answer box (through `PhoneDraft`).
 */
export function PhoneAnswers({ sessionId, children }: { /** The lesson under way, or null when there is none to answer. */ sessionId: string | null; children: (button: ReactNode) => ReactNode }) {
  const [link, setLink] = useState<Link | null>(null);
  const [status, setStatus] = useState<{ connected: boolean; drafts: Draft[] } | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A link opened earlier for this lesson (the page was reloaded) is picked up again; its code can't be shown again, but its drafts are.
  useEffect(() => {
    let live = true;
    setLink(null);
    setStatus(null);
    setShown(false);
    setError(null);
    if (!sessionId) return;
    api.phoneStatus(sessionId).then((s) => live && s.open && setStatus({ connected: s.connected, drafts: s.drafts })).catch(() => {});
    return () => {
      live = false;
    };
  }, [sessionId]);
  const open = status !== null;
  useEffect(() => {
    if (!open || !sessionId) return;
    // An answer still on its way when the lesson changes, or the link is stopped, isn't for what is shown now.
    let live = true;
    const t = setInterval(() => {
      api
        .phoneStatus(sessionId)
        .then((s) => {
          if (!live) return;
          if (s.open) setStatus({ connected: s.connected, drafts: s.drafts });
          else {
            // It ended (it ran out, or the lesson did): the panel with its code goes too.
            setStatus(null);
            setLink(null);
            setShown(false);
          }
        })
        .catch(() => {});
    }, 2500);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [open, sessionId]);

  async function start() {
    if (busy || !sessionId) return;
    setBusy(true);
    setError(null);
    try {
      setLink(await api.openPhoneLink(sessionId));
      setStatus({ connected: false, drafts: [] });
      setShown(true);
    } catch (e) {
      setError((e as Error).message);
      setShown(true);
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    if (sessionId) await api.closePhoneLink(sessionId).catch(() => {});
    setLink(null);
    setStatus(null);
    setShown(false);
  }

  const drafts = new Map((status?.drafts ?? []).map((d) => [d.key, d]));
  const button = !sessionId ? null : (
    <button type="button" className="btn ghost small" disabled={busy} onClick={() => (open || error ? setShown((s) => !s) : void start())}>
      {open ? (status!.connected ? "Phone connected" : "Waiting for your phone") : "Answer on my phone"}
    </button>
  );
  return (
    <Drafts.Provider value={drafts}>
      {children(button)}
      {shown && (
        <div className="phone-link panel" role="dialog" aria-label="Answer on my phone">
          {error && !open ? (
            <p className="error-text" role="alert">{error}</p>
          ) : link ? (
            <>
              <Qr modules={link.qr} />
              <p>
                <strong>{status?.connected ? "Your phone is connected." : "Scan this with your phone's camera."}</strong>
              </p>
              <p className="hint">
                It opens this lesson's questions in the phone's browser; both must be on the same Wi-Fi. What you send is encrypted, shows here as a draft beside each question, and is graded only when you submit it on this computer. The link works on the first phone that opens it, for this lesson, for 3 hours.
              </p>
            </>
          ) : (
            <p className="hint">A phone link is open for this lesson{status?.connected ? ", and your phone is connected" : ""}. To show a new code, stop it and open another.</p>
          )}
          <div className="highlight-note-foot">
            {open ? <button type="button" className="btn ghost small" onClick={() => void stop()}>Stop the link</button> : <button type="button" className="btn small" disabled={busy} onClick={() => void start()}>Try again</button>}
            <button type="button" className="btn small" onClick={() => setShown(false)}>{open ? "Hide" : "Close"}</button>
          </div>
        </div>
      )}
    </Drafts.Provider>
  );
}
