import { ConfirmButton } from "./Confirm.tsx";
import { VectorDiagram } from "./VectorDiagram.tsx";
import { parseVectors } from "./vectors.ts";
import { TutorArtworks } from "./TutorArtworks.tsx";
import { useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import type { SpaceMessage, SpaceView, TutorSentence } from "./api.ts";
import { CostHint } from "./CostEstimate.tsx";
import { CheckUnderstanding } from "./CheckUnderstanding.tsx";
import { InlineText } from "./MathText.tsx";
import { SuggestedGoals, useStartedGoals } from "./SuggestedGoals.tsx";

/** Something asked for from the document: a selected passage to ask about, or to have explained simply. */
export interface TutorRequest {
  sourceId: number;
  text: string;
  explain: boolean;
  /** Changes with each request, so the same passage can be asked about twice. */
  seq: number;
}

/** The document's words behind a reply, each once, in the order they are first used: what the numbers in the text count. */
const citedIn = (sentences: TutorSentence[]) => sentences.filter((s) => s.quote && s.sourceId !== null).filter((s, k, all) => all.findIndex((x) => x.quote === s.quote) === k);

/**
 * A reply as prose. A sentence that comes from the document ends with a small number: press it to
 * open the document at those words. `live`: the reply is still being written, and each sentence
 * fades in as it arrives.
 */
function Prose({ sentences, cited = citedIn(sentences), live = false, onRead }: { sentences: TutorSentence[]; /** The reply's quotes, when these are only some of its sentences: the numbers count across the whole reply. */ cited?: TutorSentence[]; live?: boolean; onRead: (sourceId: number, passage?: string) => void }) {
  const numberOf = (quote: string) => cited.findIndex((c) => c.quote === quote) + 1;
  return (
    <p className={`tutor-prose ${live ? "live" : ""}`}>
      {sentences.map((s, j) => (
        <span key={j} className="tutor-s">
          {/* A sentence is one run of text: display math is shown in line, and a stray line break is a space. */}
          <InlineText text={s.text.replace(/\$\$/g, "$").replace(/\s*\n+\s*/g, " ")} />
          {s.quote && s.sourceId !== null && (
            <button type="button" className="cite" title={`“${s.quote}”`} aria-label={`Source ${numberOf(s.quote)}: open the document at these words`} onClick={() => onRead(s.sourceId!, s.quote!)}>{numberOf(s.quote)}</button>
          )}{" "}
        </span>
      ))}
    </p>
  );
}

/**
 * The tutor beside a space's document (D66, RN2): one running conversation. What it says the
 * document says carries a small number that opens the document at the words it rests on (checked against the saved copy);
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
  /** The reply being explained back (Check my understanding). */
  const [checking, setChecking] = useState<number | null>(null);
  /** The reply that just finished: what follows its text (sources, goals, actions) eases in, once. */
  const [arrived, setArrived] = useState<number | null>(null);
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
    if (shown.current) end.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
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
      setArrived(added[added.length - 1]?.id ?? null);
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
      setChecking(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const who = view?.ask;
  const ready = question.trim().length >= 2 || !!about;
  const sent = who ? (who.local ? `Passages are picked on this computer, and ${who.model} answers from them here.` : `Passages are picked on this computer. Only those, this conversation and your open questions are sent to ${who.model}.`) : "";
  const empty = messages !== null && messages.length === 0 && !waiting;
  return (
    <div className="panel space-tutor">
      {empty && (
        <div className="tutor-welcome">
          <h3>Ask about what you're reading</h3>
          <p className="muted">Select any passage to ask about it, or start here. A numbered sentence comes from the document: press the number to see where. The rest is the tutor's own explanation.</p>
          {/* Not while a passage is attached or a question is half typed: a starter would replace them. */}
          {!about && !question.trim() && (
            <>
              <div className="tutor-starters">
                {STARTERS.map((q) => (
                  <button key={q} type="button" className="btn secondary small" disabled={!who} onClick={() => void send({ question: q })}>{q}</button>
                ))}
              </div>
              {who?.estimate && <span className="hint">Each of these asks at once: <CostHint estimate={who.estimate} per="question" /></span>}
            </>
          )}
        </div>
      )}
      <div className="tutor-log" aria-live="polite" aria-relevant="additions">
        {messages?.map((m, i) => {
          if (m.role === "user") {
            return (
              <div key={m.id} className="bubble user">
                {m.quote && <blockquote>{m.quote.length > 220 ? `${m.quote.slice(0, 220)}…` : m.quote}</blockquote>}
                {m.text}
              </div>
            );
          }
          const sentences = m.sentences ?? [];
          const cited = citedIn(sentences);
          return (
            <div key={m.id} className={`tutor-reply ${m.id === arrived ? "arrived" : ""}`}>
              {m.term && sentences.length > 0 ? (
                // A few selected words, explained (RN2f): a definition, then where the document uses the term.
                <div className="term-card">
                  <h3 className="term-name">{m.term}</h3>
                  {sentences.some((s) => !s.quote) && (
                    <>
                      <div className="term-label">What it is (the tutor's explanation)</div>
                      <Prose sentences={sentences.filter((s) => !s.quote)} cited={cited} onRead={onRead} />
                    </>
                  )}
                  {sentences.some((s) => s.quote) && (
                    <>
                      <div className="term-label">In this document</div>
                      <Prose sentences={sentences.filter((s) => s.quote)} cited={cited} onRead={onRead} />
                    </>
                  )}
                </div>
              ) : sentences.length > 0 ? (
                <Prose sentences={sentences} onRead={onRead} />
              ) : (
                <p className="muted">The tutor's answer couldn't be backed by the document's own words, so it isn't shown. Try asking another way.</p>
              )}
              <div className="tutor-after">
                {cited.length > 0 && (
                  <ol className="tutor-sources" aria-label="Where this comes from">
                    {cited.map((c, k) => (
                      <li key={k}>
                        <button type="button" title={`“${c.quote}”`} onClick={() => onRead(c.sourceId!, c.quote!)}>
                          <span className="cite" aria-hidden="true">{k + 1}</span>
                          {/* With quotes from several documents, a section's name alone doesn't say which. */}
                          <span>{c.where && new Set(cited.map((x) => x.sourceId)).size > 1 ? `${c.title}, ${c.where}` : (c.where ?? c.title)}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                <TutorArtworks works={m.artworks ?? []} />
                {/* Vectors the tutor asked to have drawn (X2). */}
                {m.drawing && parseVectors(m.drawing) && <VectorDiagram spec={parseVectors(m.drawing)!} />}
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
                {sentences.length > 0 && (
                  <div className="tutor-meta">
                    {cited.length === 0 && !m.term && <span>From the tutor, not the document.</span>}
                    {m.dropped > 0 && <span>{m.dropped === 1 ? "1 sentence left out: its quote isn't in the document." : `${m.dropped} sentences left out: their quotes aren't in the document.`}</span>}
                    {kept.has(m.id) ? <span role="status">Kept in your notebook ✓</span> : <button type="button" className="link" disabled={keeping} onClick={() => void keep(m, messages[i - 1])}>Keep in notebook</button>}
                    {who && checking !== m.id && (
                      <button type="button" className="link" onClick={() => setChecking(m.id)}>{m.check ? `Your explanation: ${Math.round(m.check.score * 100)}%` : "Check my understanding"}</button>
                    )}
                    {/* Ask more about a defined term: it is attached, from the document it was selected in, to the next question. */}
                    {m.term && m.termSourceId !== null && messages[i - 1]?.quote && (
                      <button type="button" className="link" onClick={() => { setAbout({ sourceId: m.termSourceId!, text: messages[i - 1]!.quote! }); input.current?.focus(); }}>Ask about it</button>
                    )}
                  </div>
                )}
                {checking === m.id && (
                  <CheckUnderstanding
                    slug={slug}
                    message={m}
                    estimate={view?.check?.estimate}
                    onChecked={(next) => {
                      setMessages((all) => (all ?? []).map((x) => (x.id === next.id ? next : x)));
                      if (next.check?.kept) onKept();
                    }}
                    onClose={() => setChecking(null)}
                  />
                )}
              </div>
            </div>
          );
        })}
        {waiting && (
          <>
            <div className="bubble user arriving">
              {waiting.quote && <blockquote>{waiting.quote.length > 220 ? `${waiting.quote.slice(0, 220)}…` : waiting.quote}</blockquote>}
              {waiting.text}
            </div>
            {/* Each sentence shows as soon as it is written and checked (RN2c); more are on the way. */}
            <div className="tutor-reply live">
              {arriving.length > 0 && <Prose sentences={arriving} live onRead={onRead} />}
              <div className="tutor-reading" role="status">
                <span className="dots" aria-hidden="true"><i /><i /><i /></span>
                {arriving.length ? "Writing" : "Reading the document"}
              </div>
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
            <div className="asking-about-head">
              <span className="hint">Asking about</span>
              <button type="button" className="icon-btn small" aria-label="Remove" title="Don't ask about this" onClick={() => setAbout(null)}>×</button>
            </div>
            <blockquote>{about.text.length > 200 ? `${about.text.slice(0, 200)}…` : about.text}</blockquote>
          </div>
        )}
        <div className="tutor-ask-row">
          <input ref={input} type="text" value={question} maxLength={500} placeholder={about ? "Your question about this passage" : "Ask about this document"} aria-label="Your question for the tutor" onChange={(e) => setQuestion(e.target.value)} />
          <button type="submit" className="btn" disabled={!ready || !!waiting || !who}>Ask</button>
        </div>
        {!empty && (
          <div className="tutor-ask-row tutor-foot">
            {/* What a question costs and where the passages go, always in sight. */}
            <span className="hint">
              {who?.estimate && <CostHint estimate={who.estimate} per="question" />}
              {who && (who.local ? ` · answered on this computer by ${who.model}` : ` · passages sent to ${who.model}`)}
            </span>
            {messages && messages.length > 0 && <ConfirmButton className="link" ask="Clear this conversation? Replies you kept stay in your notebook." yes="Clear it" onConfirm={() => void startOver()}>Start over</ConfirmButton>}
          </div>
        )}
      </form>
      {empty && sent && <p className="hint">{sent}</p>}
      {view && !who && <p className="hint">Connect a model in Settings to ask.</p>}
    </div>
  );
}

/** A few ways in, for an empty conversation. */
const STARTERS = ["What is this about?", "What should I know first?", "Suggest learning goals for this"];
