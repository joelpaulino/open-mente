import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { LuSmartphone } from "react-icons/lu";
import * as api from "./api.ts";
import type { PhoneDraft as Draft, PhoneLink as Link, PhonePhoto as Photo, PhoneSees } from "./api.ts";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";

/** What the phone has sent for this lesson, by the answer box each belongs to: typed drafts, and photos of handwritten work. */
type Sent = Awaited<ReturnType<typeof api.discardPhonePhoto>>;
const Drafts = createContext<{
  target: string | null;
  drafts: ReadonlyMap<string, Draft>;
  photos: ReadonlyMap<string, Photo>;
  took: (target: string, status: Sent) => void;
  /** What a photo can be used for here (PH9). */
  sees: PhoneSees;
  /** A photo's reading was put in its question's answer box (PH10). */
  used: (key: string, at: string) => void;
  /** A question's answer was submitted here: the photo whose reading is in its box is done with (PH10). */
  submitted: (key: string) => void;
}>({ target: null, drafts: new Map(), photos: new Map(), took: () => {}, sees: { read: true, grade: false }, used: () => {}, submitted: () => {} });

/**
 * Call once a question's answer is submitted on this page (PH10): a phone photo whose reading was put in the box stays
 * beside it until then, and is forgotten then, as on the phone. A photo not read into the box, or taken again since, stays.
 */
export function usePhotoSubmitted(): (key: string) => void {
  return useContext(Drafts).submitted;
}

/**
 * A photo of handwritten work sent from the phone (PH2): shown beside what was read from it, for
 * the learner to check and correct before it becomes their answer. Reading it is one model call
 * (its cost is by the button). It stays until the answer is submitted (PH10), or it isn't wanted.
 */
function PhonePhoto({ target, photo, onUse, took, sees, gradable, markUsed }: { /** Its reading was put in the box (PH10). */ markUsed: (key: string, at: string) => void; target: string; photo: Photo; onUse: (text: string) => void; /** What the phone has sent, after this photo was forgotten. */ took: (status: Awaited<ReturnType<typeof api.discardPhonePhoto>>) => void; sees: PhoneSees; /** The question can be graded from a photo (PH9). */ gradable: boolean }) {
  const costs = useActionEstimates();
  const [read, setRead] = useState<string | null>(null);
  /** The photo whose reading is in the answer box (PH10). */
  const [used, setUsed] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new photo for the question starts over; a reading still on its way is for the old one.
  const shown = useRef(photo.at);
  shown.current = photo.at;
  useEffect(() => {
    setRead(null);
    setError(null);
  }, [photo.at]);
  async function reading() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const asked = photo.at;
    try {
      const r = await api.readPhonePhoto(target, photo.key);
      if (shown.current === asked && (r.at === null || r.at === asked)) setRead(r.text);
    } catch (e) {
      if (shown.current === asked) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** Graded from the photo as it is (PH9): the page reads the grade again once the gateway says so. */
  async function submitting() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      took((await api.submitPhonePhoto(target, photo.key)).status);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const graded = gradable && sees.grade;
  async function done(text: string | null) {
    // Used: in the answer box, and the photo stays beside it until the answer is submitted (PH10).
    if (text !== null) {
      onUse(text);
      setRead(null);
      setUsed(photo.at);
      markUsed(photo.key, photo.at);
      return;
    }
    // Only the photo that was shown here: one taken again meanwhile stays, to be looked at.
    const now = await api.discardPhonePhoto(target, photo.key, photo.at).catch(() => null);
    if (now) took(now);
  }
  return (
    <div className="phone-draft phone-photo" role="status">
      <span className="hint">A photo from your phone, {new Date(photo.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
      <button type="button" className={`phone-photo-view ${large ? "large" : ""}`} title={large ? "Show it smaller" : "Show it larger"} onClick={() => setLarge((l) => !l)}>
        <img src={api.phonePhotoUrl(target, photo.key, photo.at)} alt="Your handwritten work" />
      </button>
      {used === photo.at && read === null ? (
        <span className="phone-photo-actions">
          <span className="hint">What was read from it is in your answer box. The photo stays here until you submit.</span>
          <button type="button" className="link" disabled={busy} onClick={() => void done(null)}>Discard the photo</button>
        </span>
      ) : read === null ? (
        <>
          <span className="phone-photo-actions">
            {/* Two ways (PH9): graded as it is, in one call; or read into text, checked, then submitted. Each only by a model that can see it. */}
            {graded && (
              <>
                <button type="button" className="btn small" disabled={busy} onClick={() => void submitting()}>{busy ? "Grading…" : "Submit the photo"}</button>
                <ActionCost estimate={costs?.gradePhoto} />
              </>
            )}
            {sees.read && (
              <>
                <button type="button" className="btn secondary small" disabled={busy} onClick={() => void reading()}>{busy ? "Reading…" : "Read my handwriting"}</button>
                <ActionCost estimate={costs?.handwriting} />
              </>
            )}
            <button type="button" className="link" disabled={busy} onClick={() => void done(null)}>Discard the photo</button>
          </span>
          <span className="hint">
            {graded && sees.read
              ? "Submit the photo grades it as it is: your grader's model reads it and grades it in one step, and what it read is kept as your answer. Or read it into text first, to check and correct before you submit."
              : graded
                ? "Submit the photo grades it as it is: your grader's model reads it and grades it in one step, and what it read is kept as your answer. (Your tutor's model can't see pictures, so it can't read it into text for you.)"
                : sees.read
                  ? "The photo goes to your tutor's model, which copies it into text and formulas as written, mistakes included, for you to check. Nothing is graded yet."
                  : "Your models can't see pictures, so this photo can't be read or graded here. Type your answer, or choose a model that can see pictures in Settings."}
          </span>
        </>
      ) : (
        <>
          <label className="field">
            <span>What was read. Correct anything it got wrong:</span>
            <textarea rows={6} value={read} maxLength={6000} onChange={(e) => setRead(e.target.value)} />
          </label>
          <span className="phone-photo-actions">
            <button type="button" className="btn small" disabled={!read.trim()} onClick={() => void done(read)}>Use this as my answer</button>
            <button type="button" className="link" disabled={busy || !sees.read} onClick={() => void reading()}>{busy ? "Reading…" : "Read it again"}</button>
            <ActionCost estimate={costs?.handwriting} />
            <button type="button" className="link" onClick={() => void done(null)}>Discard the photo</button>
          </span>
          <span className="hint">Using it puts it in the answer box; the photo stays here until you submit the answer yourself.</span>
        </>
      )}
      {error && <span className="error-text" role="alert">{error}</span>}
    </div>
  );
}

/**
 * Beside an answer box: the answer typed on the phone for that question (PH1), with a button to put
 * it in the box. It is a draft: nothing is graded until the learner submits it here.
 */
export function PhoneDraft({ k, current, onUse, describe, photoGradable = false }: { k: string; /** What the box holds now. */ current: string; onUse: (text: string) => void; /** How a choice or an order reads (the phone sends option numbers). */ describe?: (text: string) => string; /** Its photo can be graded as it is (PH9): a written check question, or a worked problem. */ photoGradable?: boolean }) {
  const all = useContext(Drafts);
  const draft = all.drafts.get(k);
  const photo = all.photos.get(k);
  const id = all.target;
  const typed = !draft || draft.text === current ? null : (
    <div className="phone-draft" role="status">
      <span className="hint">From your phone, {new Date(draft.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
      <blockquote>{(() => {
        const shown = describe ? describe(draft.text) : draft.text;
        return shown.length > 400 ? `${shown.slice(0, 400)}…` : shown;
      })()}</blockquote>
      <button type="button" className="btn secondary small" onClick={() => onUse(draft.text)}>{current.trim() ? "Replace my answer with it" : "Use it"}</button>
    </div>
  );
  // Both, when the phone sent both for the question.
  return (
    <>
      {photo && id && <PhonePhoto target={id} photo={photo} onUse={onUse} took={(status) => all.took(id, status)} sees={all.sees} gradable={photoGradable} markUsed={all.used} />}
      {typed}
    </>
  );
}

/** The QR code: dark squares on white whatever the theme, with the quiet border scanners need. */
function Qr({ modules }: { modules: boolean[][] }) {
  const n = modules.length;
  const path = modules.flatMap((row, r) => row.flatMap((dark, c) => (dark ? [`M${c + 4} ${r + 4}h1v1h-1z`] : []))).join("");
  return (
    <svg className="phone-qr" viewBox={`0 0 ${n + 8} ${n + 8}`} role="img" aria-label="QR code to open these questions on your phone" shapeRendering="crispEdges">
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
export function PhoneAnswers({ target, children, onGraded }: { /** The page's address (a lesson's, a practice page's, a worksheet's: see `api.phonePath`), or null when there is nothing to answer. */ target: string | null; children: (button: ReactNode) => ReactNode; /** An answer submitted on the phone was graded: the page is read again (PH4). */ onGraded?: () => void }) {
  const [link, setLink] = useState<Link | null>(null);
  const [status, setStatus] = useState<{ connected: boolean; drafts: Draft[]; photos: Photo[] } | null>(null);
  /** What a photo can be used for here (PH9), as the gateway last said. */
  const [sees, setSees] = useState<PhoneSees>({ read: true, grade: false });
  const [shown, setShown] = useState(false);
  /** How many answers the phone had graded, as last seen: a link starts from none, one picked up again from its own count. */
  const gradedRef = useRef(0);
  const onGradedRef = useRef(onGraded);
  onGradedRef.current = onGraded;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A link opened earlier for this lesson (the page was reloaded) is picked up again; its code can't be shown again, but its drafts are.
  useEffect(() => {
    let live = true;
    setLink(null);
    setStatus(null);
    setShown(false);
    setError(null);
    if (!target) return;
    api
      .phoneStatus(target)
      .then((s) => {
        if (!live || !s.open) return;
        gradedRef.current = s.graded ?? 0;
        setStatus({ connected: s.connected, drafts: s.drafts, photos: s.photos ?? [] });
        if (s.sees) setSees(s.sees);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [target]);
  const open = status !== null;
  useEffect(() => {
    if (!open || !target) return;
    // An answer still on its way when the lesson changes, or the link is stopped, isn't for what is shown now.
    let live = true;
    const t = setInterval(() => {
      api
        .phoneStatus(target)
        .then((s) => {
          if (!live) return;
          // The phone had an answer graded since last time: the lesson shows it.
          if (s.open && (s.graded ?? 0) !== gradedRef.current) {
            gradedRef.current = s.graded ?? 0;
            onGradedRef.current?.();
          }
          if (s.open) {
            setStatus({ connected: s.connected, drafts: s.drafts, photos: s.photos ?? [] });
            if (s.sees) setSees(s.sees);
          } else {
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
  }, [open, target]);

  async function start() {
    if (busy || !target) return;
    setBusy(true);
    setError(null);
    try {
      setLink(await api.openPhoneLink(target));
      gradedRef.current = 0;
      setStatus({ connected: false, drafts: [], photos: [] });
      setShown(true);
    } catch (e) {
      setError((e as Error).message);
      setShown(true);
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    if (target) await api.closePhoneLink(target).catch(() => {});
    setLink(null);
    setStatus(null);
    setShown(false);
  }

  const drafts = new Map((status?.drafts ?? []).map((d) => [d.key, d]));
  const photos = new Map((status?.photos ?? []).map((p) => [p.key, p]));
  /** What the phone has sent, as the computer was just told (a photo was used or discarded): for the lesson shown now only. */
  const took = (forSession: string, now: Sent) => {
    if (forSession === target && now.open) setStatus({ connected: now.connected, drafts: now.drafts, photos: now.photos ?? [] });
  };
  /** Which photo's reading is in each question's box (PH10): that one, and only that one, goes when the answer is submitted. */
  const usedRef = useRef(new Map<string, string>());
  const used = (key: string, at: string) => void usedRef.current.set(key, at);
  /** The answer to a question was submitted here (PH10): the photo read into its box goes (by its time: a photo taken again since stays). */
  const submitted = (key: string) => {
    const at = usedRef.current.get(key);
    usedRef.current.delete(key);
    if (!target || !at) return;
    const forTarget = target;
    void api.discardPhonePhoto(forTarget, key, at).then((now) => took(forTarget, now), () => {});
  };
  const button = !target ? null : (
    <button type="button" className={`btn ${open ? "secondary" : "ghost"} small phone-button`} disabled={busy} onClick={() => (open || error ? setShown((s) => !s) : void start())}>
      <LuSmartphone aria-hidden="true" />
      {open ? (status!.connected ? "Phone connected" : "Waiting for your phone") : "Answer on my phone"}
    </button>
  );
  return (
    <Drafts.Provider value={{ target, drafts, photos, took, sees, used, submitted }}>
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
                It opens these questions in the phone's browser; both must be on the same Wi-Fi. What you send is encrypted. An answer you submit there is graded there and shows here too; a photo of your work can be read there or here. The link works on the first phone that opens it, for this page, for 3 hours.
              </p>
            </>
          ) : (
            <p className="hint">A phone link is open for these questions{status?.connected ? ", and your phone is connected" : ""}. To show a new code, stop it and open another.</p>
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
