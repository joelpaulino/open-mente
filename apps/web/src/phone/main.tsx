import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import nacl from "tweetnacl";
import { MathText } from "../MathText.tsx";
import { CostHint } from "../CostEstimate.tsx";
import type { Estimate } from "../api.ts";
import "../styles.css";

/**
 * The page a phone opens to answer a lesson's questions (PH1, D78). It is served by the computer on
 * the local network and holds nothing of the lesson itself: the questions arrive encrypted, and
 * answers leave encrypted, with a key that came in the QR code after the "#" (which a browser never
 * sends). Submit grades an answer at once (PH4); a photo of handwritten work is read into the
 * answer box here, to be checked and corrected before it is submitted (PH5).
 */

interface Question {
  key: string;
  group: string;
  prompt: string;
  typed: boolean;
  answer?: "text" | "choice" | "order";
  options?: string[];
  result?: { score: number; correct: boolean | null; feedback?: string | null } | null;
  /** Submit here grades it at once (PH4); otherwise what is sent is a draft for the computer. */
  gradable?: boolean;
  /** Graded by a model: it costs a call (shown by Submit). */
  byModel?: boolean;
  /** The steps and the answer together (PW2). */
  worked?: boolean;
  /** Its photo can be submitted as it is, graded from the picture (PH9): sent only when the grading model can see it. */
  photo?: boolean;
}

/** An ordering as the computer takes it: each event's number, in the order chosen. */
const startOrder = (q: Question) => (q.options ?? []).map((_, i) => i).join(",");

/** How it went, once submitted on the computer. */
function Result({ r }: { r: NonNullable<Question["result"]> }) {
  const pct = `${Math.round(r.score * 100)}%`;
  const text = r.correct === true ? "✓ Right" : r.correct === false ? (r.score > 0 ? `✗ ${pct}` : "✗ Not right") : pct;
  return (
    <div className={`phone-result ${r.correct === false || (r.correct === null && r.score < 0.6) ? "wrong" : ""}`} role="status">
      <p><strong>{text}</strong></p>
      {r.feedback && <MathText text={r.feedback} />}
    </div>
  );
}
interface Draft {
  key: string;
  text: string;
  at: string;
}
interface Photo {
  key: string;
  at: string;
  bytes: number;
}

/** Base64 of bytes, a piece at a time: a photo is too long to hand over in one go. */
function base64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64 = (b: Uint8Array) => base64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A photo can't be larger than this when it is sent; the longest side it is made smaller to; and how small it may get before it is refused. */
const PHOTO_BYTES = 900_000;
const PHOTO_SIDE = 1800;
/**
 * A photo as it is sent: drawn smaller on this phone and saved again as a JPEG, which makes it
 * quick to send and leaves out everything the camera stored with it (where it was taken, the
 * phone's model).
 */
async function shrink(file: File): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((done, fail) => {
      const el = new Image();
      el.onload = () => done(el);
      el.onerror = () => fail(new Error("That file isn't a picture this phone can open."));
      el.src = url;
    });
    for (const [side, quality] of [[PHOTO_SIDE, 0.82], [PHOTO_SIDE, 0.6], [1280, 0.6], [1024, 0.5]] as const) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This phone's browser couldn't prepare the photo.");
      // A white page behind it: a picture with see-through parts would turn black as a JPEG.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
      if (blob && blob.size <= PHOTO_BYTES) return new Uint8Array(await blob.arrayBuffer());
    }
    throw new Error("That photo is too large to send. Take it closer to the page.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const utf8 = new TextEncoder();
const text = new TextDecoder();

/** Something kept on this phone for this link; a private window may refuse, and then it lasts as long as the page. */
const memory = new Map<string, string>();
const keep = {
  get(name: string): string | null {
    try {
      return localStorage.getItem(name) ?? memory.get(name) ?? null;
    } catch {
      return memory.get(name) ?? null;
    }
  },
  set(name: string, value: string) {
    memory.set(name, value);
    try {
      localStorage.setItem(name, value);
    } catch {
      // Kept for this page only.
    }
  },
};

const linkId = location.pathname.split("/")[2] ?? "";
/** The key from the QR code: read once, kept for this link on this phone, and taken out of the address bar. */
function linkKey(): Uint8Array | null {
  const fromHash = location.hash.slice(1);
  if (fromHash) {
    keep.set(`om-phone-key:${linkId}`, fromHash);
    history.replaceState(null, "", location.pathname);
  }
  const saved = keep.get(`om-phone-key:${linkId}`);
  try {
    const key = saved ? unb64(saved) : null;
    return key && key.length === nacl.secretbox.keyLength ? key : null;
  } catch {
    return null;
  }
}
/** This phone, to the link: the first phone to use a link is the only one it answers. */
function deviceId(): string {
  const name = `om-phone-device:${linkId}`;
  const had = keep.get(name);
  if (had) return had;
  const made = b64(nacl.randomBytes(24));
  keep.set(name, made);
  return made;
}
/** Each request is numbered higher than the last, so one that is recorded and sent again is refused. */
function nextSeq(): number {
  const name = `om-phone-seq:${linkId}`;
  const seq = Math.max(Date.now(), Number(keep.get(name) ?? 0) + 1);
  keep.set(name, String(seq));
  return seq;
}

class LinkError extends Error {}

/** Requests on their way: the regular look for results waits while one is (an answer or a photo goes first, and its reply is the newer). */
let inFlight = 0;

async function send<T>(key: Uint8Array, request: Record<string, unknown>): Promise<T> {
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const seq = nextSeq();
  // "c": from the phone. The computer's replies say "s" and which request they answer.
  const sealed = nacl.secretbox(utf8.encode(JSON.stringify({ ...request, dir: "c", device: deviceId(), seq })), nonce, key);
  let res: Response;
  inFlight++;
  try {
    res = await fetch(`/p/${linkId}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ n: b64(nonce), c: b64(sealed) }) });
  } catch {
    inFlight--;
    throw new Error("Couldn't reach your computer. Check that this phone is on the same Wi-Fi and that OpenMente is open.");
  }
  inFlight--;
  if (res.status === 410) throw new LinkError("This link has ended. Open a new one on your computer.");
  if (res.status === 429) throw new Error("Too many requests at once. Wait a few seconds and try again.");
  if (!res.ok) throw new Error("Your computer didn't accept that. Scan the code again on your computer.");
  const { n, c } = (await res.json()) as { n: string; c: string };
  const plain = nacl.secretbox.open(unb64(c), unb64(n), key);
  // Only the computer has the key: a reply that doesn't open with it didn't come from the computer.
  if (!plain) throw new Error("The reply couldn't be read. Scan the code again on your computer.");
  const value = JSON.parse(text.decode(plain)) as T & { error?: string; dir?: string; re?: number };
  // It must be the computer's reply to this very request: not an earlier reply, and not a request sent back.
  if (!value || value.dir !== "s" || value.re !== seq) throw new Error("The reply couldn't be read. Scan the code again on your computer.");
  if (value.error === "other_device") throw new LinkError("This link is already in use on another phone. If that isn't yours, stop the link on your computer and open a new one.");
  if (value.error === "ended") throw new LinkError("There is nothing left to answer here. Open a new link on your computer.");
  if (value.error === "bad_answer") throw new Error("That answer doesn't fit the question. Choose again.");
  if (value.error === "busy") throw new Error("Your computer is busy with that already. Wait a moment.");
  if (value.error === "limit") throw new Error("That's as many answers as this link grades. Submit the rest on your computer.");
  if (value.error === "too_soon") throw new Error("One moment: wait a few seconds between answers.");
  if (value.error === "grading") throw new Error((value as { message?: string }).message || "It couldn't be graded. Try again.");
  if (value.error === "bad_photo") throw new Error("That photo couldn't be used. Try taking it again.");
  if (value.error === "too_many_photos") throw new Error("This link already has as many photos as it takes. Take one back first.");
  if (value.error === "no_photo") throw new Error("That photo isn't on your computer any more. Take it again.");
  if (value.error === "read_limit") throw new Error("That's as many photos as this link reads. Read the rest on your computer.");
  if (value.error === "no_vision") throw new Error("Your grading model can't see pictures. Read the photo into text instead, or type your answer.");
  if (value.error === "not_photo") throw new Error("This one can't be graded from a photo. Type your answer, or read the photo into text.");
  if (value.error === "reading") throw new Error((value as { message?: string }).message || "It couldn't be read. Try again.");
  if (value.error) throw new Error("Your computer didn't accept that.");
  return value;
}

interface Opened {
  title: string;
  questions: Question[];
  drafts: Draft[];
  photos?: Photo[];
  cost?: Estimate | null;
  /** A photo can be read on this phone (PH5), at this cost. */
  read?: boolean;
  readCost?: Estimate | null;
  /** What grading a photo as it is costs (PH9). */
  photoCost?: Estimate | null;
}

function Phone() {
  const key = useRef(linkKey());
  const [lesson, setLesson] = useState<{ title: string; questions: Question[] } | null>(null);
  /** What a model's grading of one answer costs (shown by Submit where a model grades). */
  const [cost, setCost] = useState<Estimate | null>(null);
  const [sent, setSent] = useState<Map<string, Draft>>(new Map());
  const [texts, setTexts] = useState<Record<string, string>>({});
  /** Which questions have a photo on the computer. */
  const [photos, setPhotos] = useState<Set<string>>(new Set());
  /** Whether a photo can be read here (PH5), and what a reading costs. */
  const [canRead, setCanRead] = useState(false);
  const [readCost, setReadCost] = useState<Estimate | null>(null);
  const [photoCost, setPhotoCost] = useState<Estimate | null>(null);
  /** Each question's photo as taken on this phone, to check what was read against; and which answers were read from one. */
  const [shots, setShots] = useState<Record<string, string>>({});
  const [readFrom, setReadFrom] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState<string | null>(null);

  const fail = (e: unknown) => {
    if (!(e instanceof LinkError)) return setError((e as Error).message);
    // The link is over: its key is of no more use, and isn't kept on this phone.
    try {
      localStorage.removeItem(`om-phone-key:${linkId}`);
    } catch {
      // Nothing was kept.
    }
    setEnded(e.message);
  };
  const took = (drafts: Draft[]) => setSent(new Map(drafts.map((d) => [d.key, d])));

  useEffect(() => {
    if (!key.current) return;
    const read = () =>
      send<Opened>(key.current!, { op: "open" }).then((r) => {
        setLesson({ title: r.title, questions: r.questions });
        if (r.cost) setCost(r.cost);
        setCanRead(!!r.read);
        if (r.readCost) setReadCost(r.readCost);
        if (r.photoCost) setPhotoCost(r.photoCost);
        took(r.drafts);
        setPhotos(new Set((r.photos ?? []).map((p) => p.key)));
      });
    // Looked at again every little while (and when the page comes back into view), so a question graded on
    // the computer shows how it went here. Not while something is being sent: that goes first.
    const look = () => {
      if (document.visibilityState === "visible" && inFlight === 0) read().catch((e) => e instanceof LinkError && fail(e));
    };
    const again = setInterval(look, 8000);
    document.addEventListener("visibilitychange", look);
    send<Opened>(key.current, { op: "open" })
      .then((r) => {
        setLesson({ title: r.title, questions: r.questions });
        if (r.cost) setCost(r.cost);
        setCanRead(!!r.read);
        if (r.readCost) setReadCost(r.readCost);
        if (r.photoCost) setPhotoCost(r.photoCost);
        took(r.drafts);
        setPhotos(new Set((r.photos ?? []).map((p) => p.key)));
        // What was sent before is shown again, to go on from.
        setTexts((t) => ({ ...Object.fromEntries(r.drafts.map((d) => [d.key, d.text])), ...t }));
      })
      .catch(fail);
    return () => {
      clearInterval(again);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  async function answer(q: Question, text = texts[q.key] ?? "") {
    if (busy || !key.current) return;
    setBusy(q.key);
    setError(null);
    try {
      if (q.gradable) {
        // Submit (PH4): graded now, as on the computer; how it went shows here and there.
        const r = await send<{ result?: Question["result"]; photos?: Photo[] }>(key.current, { op: "submit", key: q.key, text });
        setLesson((l) => (l ? { ...l, questions: l.questions.map((x) => (x.key === q.key ? { ...x, result: r.result ?? x.result } : x)) } : l));
        // A photo read here is done with once its answer is sent.
        if (r.photos) setPhotos(new Set(r.photos.map((p) => p.key)));
      } else {
        const r = await send<{ drafts: Draft[]; photos?: Photo[] }>(key.current, { op: "answer", key: q.key, text });
        took(r.drafts);
        if (r.photos) setPhotos(new Set(r.photos.map((p) => p.key)));
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  /** A photo of handwritten work for a question: made smaller here, then sent. With no file, the one sent is taken back. */
  async function photo(q: Question, file: File | null) {
    if (busy || !key.current) return;
    setBusy(q.key);
    setError(null);
    try {
      const bytes = file ? await shrink(file) : null;
      const r = await send<{ photos?: Photo[]; error?: string }>(key.current, { op: "photo", key: q.key, data: bytes ? base64(bytes) : null });
      setPhotos(new Set((r.photos ?? []).map((p) => p.key)));
      // Kept on this phone to show beside what is read from it; a new photo, or none, replaces it, and what was read
      // from the old one is no longer said to be from the photo shown.
      const old = shots[q.key];
      if (old) URL.revokeObjectURL(old);
      const made = bytes ? URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" })) : null;
      setShots((s) => {
        const next = { ...s };
        if (made) next[q.key] = made;
        else delete next[q.key];
        return next;
      });
      setReadFrom((s) => {
        const next = new Set(s);
        next.delete(q.key);
        return next;
      });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  /** Read the question's photo into its answer box (PH5): one model call; nothing is graded until Submit. */
  /** Submit the photo as it is (PH9): the grader's model reads it and grades it in one call; how it went shows here and there. */
  async function submitPhoto(q: Question) {
    if (busy || !key.current) return;
    setBusy(q.key);
    setError(null);
    try {
      const r = await send<{ result?: Question["result"]; photos?: Photo[] }>(key.current, { op: "submit", key: q.key, photo: true });
      setLesson((l) => (l ? { ...l, questions: l.questions.map((x) => (x.key === q.key ? { ...x, result: r.result ?? x.result } : x)) } : l));
      // The photo is done with once graded.
      if (r.photos) setPhotos(new Set(r.photos.map((p) => p.key)));
      setReadFrom((s) => {
        const next = new Set(s);
        next.delete(q.key);
        return next;
      });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function readPhoto(q: Question) {
    if (busy || !key.current) return;
    setBusy(q.key);
    setError(null);
    try {
      const r = await send<{ text: string }>(key.current, { op: "read", key: q.key });
      setTexts((t) => ({ ...t, [q.key]: r.text }));
      setReadFrom((s) => new Set(s).add(q.key));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  if (!key.current) return <main className="phone"><h1>OpenMente</h1><p className="alert error">This link is incomplete. Scan the code shown on your computer.</p></main>;
  if (ended) return <main className="phone"><h1>OpenMente</h1><p className="alert muted-alert">{ended}</p></main>;
  if (!lesson) return <main className="phone"><h1>OpenMente</h1>{error ? <p className="alert error" role="alert">{error}</p> : <p className="muted thinking">Connecting to your computer…</p>}</main>;

  const groups = [...new Set(lesson.questions.map((q) => q.group))];
  return (
    <main className="phone">
      <h1>{lesson.title}</h1>
      <p className="hint">Submit grades an answer now, and how it went shows here and on your computer. A photo of handwritten work can be submitted as it is, or read into the answer box for you to check first, when your models can see pictures.{lesson.questions.some((q) => q.key === "teach") ? " A teach-back is done on your computer." : ""}</p>
      {error && <p className="alert error" role="alert">{error}</p>}
      {groups.map((g) => (
        <section key={g}>
          <h2>{g}</h2>
          {lesson.questions.filter((q) => q.group === g).map((q) => {
            const draft = sent.get(q.key);
            const value = texts[q.key] ?? "";
            const same = !!draft && draft.text === value;
            return (
              <article key={q.key} className="panel phone-question">
                <MathText text={q.prompt} />
                {q.result && q.answer === "choice" ? (
                  <p className="hint">Answered. A multiple-choice question is answered once: its key shows with the grade.</p>
                ) : q.typed && q.answer === "choice" ? (
                  <>
                    <div className="options" role="radiogroup" aria-label="Choose one">
                      {(q.options ?? []).map((o, k) => (
                        <label key={k} className={`option ${value === String(k) ? "selected" : ""}`}>
                          <input type="radio" name={`phone-${q.key}`} checked={value === String(k)} onChange={() => setTexts((t) => ({ ...t, [q.key]: String(k) }))} />
                          <span className="dot" aria-hidden="true" />
                          <span className="option-label"><MathText text={o} /></span>
                        </label>
                      ))}
                    </div>
                    <div className="phone-send">
                      <button type="button" className="btn" disabled={busy !== null || (!q.gradable && same) || !value} onClick={() => void answer(q)}>{busy === q.key ? (q.gradable ? "Grading…" : "Sending…") : q.gradable ? (q.result ? "Submit again" : "Submit") : draft ? "Send again" : "Send to my computer"}</button>
                      {q.gradable && q.byModel && cost && <CostHint estimate={cost} />}
                      {same && <span className="hint" role="status">On your computer ✓</span>}
                    </div>
                  </>
                ) : q.typed && q.answer === "order" ? (
                  <>
                    <ol className="phone-order">
                      {(value || startOrder(q)).split(",").map(Number).map((ev, pos, all) => {
                        const move = (by: -1 | 1) => {
                          const next = [...all];
                          [next[pos], next[pos + by]] = [next[pos + by]!, next[pos]!];
                          setTexts((t) => ({ ...t, [q.key]: next.join(",") }));
                        };
                        return (
                          <li key={ev}>
                            <span><MathText text={q.options?.[ev] ?? ""} /></span>
                            <span className="phone-order-moves">
                              <button type="button" className="btn ghost small" aria-label="Earlier" disabled={pos === 0} onClick={() => move(-1)}>↑</button>
                              <button type="button" className="btn ghost small" aria-label="Later" disabled={pos === all.length - 1} onClick={() => move(1)}>↓</button>
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                    <div className="phone-send">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy !== null || (!q.gradable && !!draft && draft.text === (value || startOrder(q)))}
                        onClick={() => {
                          // The order as shown, even if nothing was moved.
                          if (!value) setTexts((t) => ({ ...t, [q.key]: startOrder(q) }));
                          void answer(q, value || startOrder(q));
                        }}
                      >
                        {busy === q.key ? (q.gradable ? "Grading…" : "Sending…") : q.gradable ? (q.result ? "Submit again" : "Submit") : draft ? "Send again" : "Send this order"}
                      </button>
                      {q.gradable && q.byModel && cost && <CostHint estimate={cost} />}
                      {!!draft && draft.text === (value || startOrder(q)) && <span className="hint" role="status">On your computer ✓</span>}
                    </div>
                  </>
                ) : q.typed ? (
                  <>
                    {/* As on the computer: the photo and its reading above the box; Submit, then the grade, below it. */}
                    {/* Only when a model here can see it, to read it or grade it (PH9): otherwise a photo would go nowhere. */}
                    {(canRead || q.photo || photos.has(q.key)) && (
                      <div className="phone-send">
                        {/* The phone's own camera, through the browser: nothing to install. */}
                        <label className={`btn secondary ${busy !== null ? "disabled" : ""}`}>
                          {photos.has(q.key) ? "Take the photo again" : "Take a photo of my work"}
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            hidden
                            disabled={busy !== null}
                            onChange={(e) => {
                              const file = e.target.files?.[0] ?? null;
                              e.target.value = "";
                              if (file) void photo(q, file);
                            }}
                          />
                        </label>
                        {photos.has(q.key) && (
                          <>
                            <span className="hint" role="status">Photo on your computer ✓</span>
                            <button type="button" className="link" disabled={busy !== null} onClick={() => void photo(q, null)}>Take it back</button>
                          </>
                        )}
                      </div>
                    )}
                    {/* Submitted as it is (PH9): graded from the picture in one call, when the grader can see it. Once read into the box, the box is what is submitted. */}
                    {photos.has(q.key) && q.photo && q.gradable && !readFrom.has(q.key) && (
                      <div className="phone-send">
                        <button type="button" className="btn" disabled={busy !== null} onClick={() => void submitPhoto(q)}>
                          {busy === q.key ? "Grading…" : q.result ? "Submit the photo again" : "Submit the photo"}
                        </button>
                        {photoCost && <CostHint estimate={photoCost} />}
                        <span className="hint phone-option-hint">Graded as it is: your grader's model reads it and grades it in one step.{canRead ? " Or read it into the box first, to check it." : ""}</span>
                      </div>
                    )}
                    {photos.has(q.key) && canRead && (
                      <div className="phone-send">
                        <button type="button" className="btn secondary" disabled={busy !== null} onClick={() => void readPhoto(q)}>
                          {busy === q.key ? "Reading…" : readFrom.has(q.key) ? "Read it again" : "Read my work"}
                        </button>
                        {readCost && <span className="phone-read-cost"><CostHint estimate={readCost} /></span>}
                        {!readFrom.has(q.key) && <span className="hint phone-option-hint">Your tutor's model copies it into the answer box, mistakes included, for you to check. It replaces what is in the box.</span>}
                      </div>
                    )}
                    {readFrom.has(q.key) && (
                      <div className="phone-read" role="status">
                        {shots[q.key] && <img src={shots[q.key]} alt="Your handwritten work" />}
                        <p className="hint">Read from your photo. Correct anything it got wrong, then submit.</p>
                      </div>
                    )}
                    <textarea rows={readFrom.has(q.key) ? 8 : 4} value={value} maxLength={6000} placeholder={q.worked ? "Your working and answer" : "Your answer"} aria-label={q.worked ? "Your working and answer" : "Your answer"} onChange={(e) => setTexts((t) => ({ ...t, [q.key]: e.target.value }))} />
                    {readFrom.has(q.key) && value.includes("$") && (
                      <div className="phone-read-preview">
                        <span className="hint">As it reads:</span>
                        <MathText text={value} />
                      </div>
                    )}
                    <div className="phone-send">
                      <button type="button" className="btn" disabled={busy !== null || (q.gradable ? !value.trim() : same || (!value.trim() && !draft))} onClick={() => void answer(q)}>
                        {busy === q.key ? (q.gradable ? "Grading…" : "Sending…") : q.gradable ? (q.result ? "Submit again" : "Submit") : draft && !value.trim() ? "Take it back" : draft ? "Send again" : "Send to my computer"}
                      </button>
                      {q.gradable && q.byModel && cost && <CostHint estimate={cost} />}
                      {same && <span className="hint" role="status">On your computer ✓</span>}
                    </div>
                  </>
                ) : (
                  <p className="hint">{q.result ? "Answered on your computer. Try it again there if you like." : "This one is answered on your computer."}</p>
                )}
                {q.result && <Result r={q.result} />}
                {/* Answered: tried again here as on the computer, except multiple choice, answered once (its key shows with the grade). */}
                {q.result && q.gradable && q.typed && q.answer !== "choice" && (
                  <p className="hint">
                    {q.key.startsWith("item:") ? "You can answer again. Your first answer is the one that counts toward mastery." : "You can answer again; your latest answer is the one that counts."}
                  </p>
                )}
              </article>
            );
          })}
        </section>
      ))}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Phone />
  </StrictMode>,
);
