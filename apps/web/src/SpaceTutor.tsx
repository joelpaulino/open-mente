import { ConfirmButton } from "./Confirm.tsx";
import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { SpaceMessage, SpaceView, TutorSentence } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";
import { SuggestedGoals, useStartedGoals } from "./SuggestedGoals.tsx";

/** Something asked for from the document: a selected passage to ask about, or to have explained simply. */
export interface TutorRequest {
  sourceId: number;
  text: string;
  explain: boolean;
  /** Changes with each request, so the same passage can be asked about twice. */
  seq: number;
}

/** A reply's sentences: each with the document's words it rests on (and a link to them), or marked as the tutor's own. */
function Sentences({ sentences, onRead }: { sentences: TutorSentence[]; onRead: (sourceId: number, passage?: string) => void }) {
  return (
    <>
      {sentences.map((s, j) => (
        <div key={j} className={`tutor-sentence ${s.quote ? "" : "own"}`}>
          <MathText text={s.text} />
          {s.quote && s.sourceId !== null && (
            <blockquote>
              “{s.quote}”
              <button type="button" className="link" onClick={() => onRead(s.sourceId!, s.quote!)}>{s.title}{s.where ? `, ${s.where}` : ""}</button>
            </blockquote>
          )}
        </div>
      ))}
    </>
  );
}

/**
 * The tutor beside a space's document (D66, RN2): one running conversation. What it says the
 * document says shows the words it rests on, checked against the saved copy, with a link to them;
 * a sentence without a quote is the tutor's own explanation. Passages are picked on this computer,
 * and only they, the recent turns and your open questions go to the model.
 */
export function SpaceTutor({
  slug,
  request,
  current,
  onRead,
  onKept,
  onGoalStarted,
  onOpenGoal,
}: {
  slug: string;
  request: TutorRequest | null;
  /** The document open beside the tutor: a kept reply with no quote of its own is filed under it. */
  current: { sourceId: number; title: string } | null;
  onRead: (sourceId: number, passage?: string) => void;
  /** A reply was kept in the notebook. */
  onKept: () => void;
  /** A suggested goal was started: the list of goals has one more. */
  onGoalStarted: () => void;
  onOpenGoal: (slug: string) => void;
}) {
  const [view, setView] = useState<SpaceView | null>(null);
  const [messages, setMessages] = useState<SpaceMessage[] | null>(null);
  const [question, setQuestion] = useState("");
  /** A passage picked with "Ask the tutor", waiting for its question. */
  const [about, setAbout] = useState<{ sourceId: number; text: string } | null>(null);
  /** The turn being answered, shown while the tutor reads. */
  const [waiting, setWaiting] = useState<{ text: string; quote: string | null } | null>(null);
  /** The reply being written: its sentences so far, each already checked against the document. */
  const [arriving, setArriving] = useState<TutorSentence[]>([]);
  const [kept, setKept] = useState<ReadonlySet<number>>(new Set());
  const { started, setStarted } = useStartedGoals(slug);
  const [keeping, setKeeping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const end = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    api.getSpace(slug).then((v) => live && setView(v)).catch(() => {});
    api.getSpaceTutor(slug).then((m) => live && setMessages(m)).catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [slug]);
  // A new turn is brought into view; opening the space with a conversation already in it doesn't move the page.
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) end.current?.scrollIntoView({ block: "nearest" });
    else shown.current = messages !== null;
  }, [messages?.length, waiting, arriving.length]);

  async function send(turn: { question?: string; selection?: { sourceId: number; text: string }; explain?: boolean }) {
    if (waiting) return;
    setError(null);
    setWaiting({ text: turn.question ?? (turn.explain ? "Explain this simply." : "What does this mean?"), quote: turn.selection?.text ?? null });
    // What was typed and attached goes with the turn now: anything written while it's answered is for the next one.
    const typed = { question, about };
    if (!turn.explain) {
      setQuestion("");
      setAbout(null);
    }
    try {
      const added = await api.askSpaceTutor(slug, turn, (s) => setArriving((a) => [...a, s]));
      setMessages((m) => [...(m ?? []), ...added]);
    } catch (e) {
      setError((e as Error).message);
      // Not sent: put it back, unless something newer was written meanwhile.
      if (!turn.explain) {
        setQuestion((q) => q || typed.question);
        setAbout((a) => a ?? typed.about);
      }
    } finally {
      setWaiting(null);
      setArriving([]);
    }
  }
  // From the document: "Explain simply" is asked at once; "Ask the tutor" waits for the question.
  // While another turn is being answered (or with no model to ask), the passage is attached instead, so it isn't lost.
  useEffect(() => {
    if (!request) return;
    const selection = { sourceId: request.sourceId, text: request.text };
    if (request.explain && !waiting && view?.ask) void send({ selection, explain: true });
    else {
      setAbout(selection);
      input.current?.focus();
    }
  }, [request?.seq]);

  /** A reply as a note: titled with the question it answered, each quoted sentence with its quote and where it is from. */
  async function keep(reply: SpaceMessage, asked: SpaceMessage | undefined) {
    if (keeping) return;
    setKeeping(true);
    setError(null);
    try {
      const { notebook } = await api.getGoalNotebook(slug);
      const sentences = reply.sentences ?? [];
      const from = sentences.find((s) => s.sourceId !== null);
      const origin = from ? { resourceId: from.sourceId!, label: from.title ?? "" } : current ? { resourceId: current.sourceId, label: current.title } : null;
      await api.addNote(notebook.id, {
        title: (asked?.text ?? "From your tutor").slice(0, 200),
        doc: api.textToDoc(sentences.map((s) => (s.quote ? `${s.text}\n\n“${s.quote}” (${s.title}${s.where ? `, ${s.where}` : ""})` : s.text)).join("\n\n")),
        ...(asked?.quote ? { quote: asked.quote.slice(0, 4000) } : {}),
        ...(origin ? { origin: { kind: "resource" as const, label: origin.label.slice(0, 200), resourceId: origin.resourceId, by: "tutor" as const } } : {}),
      });
      setKept((k) => new Set(k).add(reply.id));
      onKept();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setKeeping(false);
    }
  }
  async function startOver() {
    try {
      setMessages(await api.clearSpaceTutor(slug));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** The document a defined term was selected in: where a quote of the reply is from, or the one open now. */
  const askAbout = (reply: SpaceMessage) => reply.sentences?.find((s) => s.sourceId !== null)?.sourceId ?? current?.sourceId ?? null;
  const who = view?.ask;
  const ready = question.trim().length >= 2 || !!about;
  return (
    <div className="panel space-tutor">
      <p className="hint">
        Ask about what you're reading. What the tutor says the document says shows the words it rests on. The passages are picked on this computer
        {who ? (who.local ? `; ${who.model} answers from them here.` : `, and only those, with this conversation and your open questions, are sent to ${who.model}.`) : "."}
      </p>
      <div className="tutor-log" aria-live="polite">
        {messages?.map((m, i) =>
          m.role === "user" ? (
            <div key={m.id} className="bubble user">
              {m.quote && <blockquote>{m.quote.length > 280 ? `${m.quote.slice(0, 280)}…` : m.quote}</blockquote>}
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="bubble assistant">
              {m.term && (m.sentences ?? []).length > 0 ? (
                // A few selected words, explained: a definition, then where the document uses the term.
                <div className="term-card">
                  <div className="term-name">{m.term}</div>
                  {(m.sentences ?? []).some((s) => !s.quote) && <div className="term-label">What it is (the tutor's explanation)</div>}
                  <Sentences sentences={(m.sentences ?? []).filter((s) => !s.quote)} onRead={onRead} />
                  {(m.sentences ?? []).some((s) => s.quote) && <div className="term-label">In this document</div>}
                  <Sentences sentences={(m.sentences ?? []).filter((s) => s.quote)} onRead={onRead} />
                </div>
              ) : (
                <Sentences sentences={m.sentences ?? []} onRead={onRead} />
              )}
              <SuggestedGoals
                fromSlug={slug}
                goals={m.goals}
                started={started}
                onStarted={(now) => {
                  setStarted(now);
                  onGoalStarted();
                }}
                onOpenGoal={onOpenGoal}
              />
              {(m.sentences ?? []).length === 0 && <p className="muted">The tutor's answer couldn't be backed by the document's own words, so it isn't shown. Try asking another way.</p>}
              {!m.term && (m.sentences ?? []).some((s) => !s.quote) && <p className="hint">{(m.sentences ?? []).some((s) => s.quote) ? "Sentences without a quote are the tutor's own explanation, not the document's words." : "This is the tutor's own explanation, not the document's words."}</p>}
              {m.dropped > 0 && (m.sentences ?? []).length > 0 && <p className="hint">{m.dropped === 1 ? "One sentence was" : `${m.dropped} sentences were`} left out: the words given for {m.dropped === 1 ? "it" : "them"} aren't in the document.</p>}
              {(m.sentences ?? []).length > 0 && (
                <div>
                  {kept.has(m.id) ? <span className="hint" role="status">Kept in this space's notebook.</span> : <button type="button" className="btn ghost small" disabled={keeping} onClick={() => void keep(m, messages[i - 1])}>Keep in notebook</button>}
                  {m.term && messages[i - 1]?.quote && askAbout(m) !== null && (
                    <button type="button" className="btn ghost small" onClick={() => { setAbout({ sourceId: askAbout(m)!, text: messages[i - 1]!.quote! }); input.current?.focus(); }}>Ask about it</button>
                  )}
                </div>
              )}
            </div>
          ),
        )}
        {waiting && (
          <>
            <div className="bubble user">
              {waiting.quote && <blockquote>{waiting.quote.length > 280 ? `${waiting.quote.slice(0, 280)}…` : waiting.quote}</blockquote>}
              {waiting.text}
            </div>
            <div className="bubble assistant">
              {/* Each sentence shows as soon as it is written and checked; more are on the way. */}
              <Sentences sentences={arriving} onRead={onRead} />
              <span className="muted thinking">{arriving.length ? "Writing…" : "Reading…"}</span>
            </div>
          </>
        )}
        <div ref={end} />
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <form
        className="tutor-ask"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !waiting) void send({ ...(question.trim() ? { question: question.trim() } : {}), ...(about ? { selection: about } : {}) });
        }}
      >
        {about && (
          <div className="tutor-about">
            <blockquote>{about.text.length > 200 ? `${about.text.slice(0, 200)}…` : about.text}</blockquote>
            <button type="button" className="link" onClick={() => setAbout(null)}>Remove</button>
          </div>
        )}
        <div className="tutor-ask-row">
          <input ref={input} type="text" value={question} maxLength={500} placeholder={about ? "Your question about this passage" : "Ask about this document"} aria-label="Your question for the tutor" onChange={(e) => setQuestion(e.target.value)} />
          <button type="submit" className="btn" disabled={!ready || !!waiting || !who}>Ask</button>
        </div>
        <div className="tutor-ask-row">
          {who?.estimate && <CostHint estimate={who.estimate} per="question" />}
          {messages && messages.length > 0 && <ConfirmButton className="link" ask="Clear this conversation? Replies you kept stay in your notebook." yes="Clear it" onConfirm={() => void startOver()}>Start over</ConfirmButton>}
        </div>
      </form>
      {view && !who && <p className="hint">Connect a model in Settings to ask.</p>}
    </div>
  );
}
