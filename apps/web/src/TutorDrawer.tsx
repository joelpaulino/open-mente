import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Estimate, SessionView } from "./api.ts";
import { ConfirmButton } from "./Confirm.tsx";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";
import { MathText } from "./MathText.tsx";
import { replyParts, type OfferedWorksheet } from "./suggested.ts";
import { SuggestedGoals, useStartedGoals } from "./SuggestedGoals.tsx";
import { TutorArtworks } from "./TutorArtworks.tsx";
import { WorkedAnswer } from "./WorkedAnswer.tsx";

/** The longest question a tutor takes. */
const QUESTION_MAX = 4000;

/** A message of a conversation with the tutor. */
export type TutorMessage = SessionView["messages"][number];

/** How a question reaches a tutor: the lesson's (kept with the lesson), or the one beside practice (kept by the page). */
export type TutorSend = (
  question: string,
  onDelta: (text: string) => void,
  opts: { graded: boolean; onChecking: () => void; quote: string | null; /** The quote is a problem being worked on. */ problem: boolean; /** The conversation before this question. */ history: TutorMessage[] },
) => Promise<void>;


/** A user message that ends with a blank line and quoted lines ("> …"): the question, then the highlighted passage. */
function quoted(text: string): { quote: string | null; rest: string } {
  const lines = text.split("\n");
  let n = lines.length;
  while (n > 0 && lines[n - 1]!.startsWith(">")) n--;
  // Only the app's own shape counts: a question, a blank line, then the quote.
  if (n === lines.length || n < 2 || lines[n - 1] !== "") return { quote: null, rest: text };
  return { quote: lines.slice(n).map((l) => l.replace(/^> ?/, "")).join("\n"), rest: lines.slice(0, n - 1).join("\n").trim() };
}

/** The tutor's panel: the conversation, what is being asked about, and the question box. Beside a lesson, and beside practice (PT2). */
export function TutorDrawer({
  initial,
  send,
  concept = null,
  gradedOption = true,
  formulas = false,
  intro = "Stuck on something in the lesson? Ask. For practice problems, the tutor gives hints, not answers.",
  slug,
  onGoalStarted,
  onOpenGoal,
  onWorksheet,
  open,
  onClose,
  quote,
  quoteIsProblem = false,
  onClearQuote,
  onRestoreQuote,
  onKeep,
  title = "Ask the tutor",
  estimate,
  goalsFrom,
  onClear,
  canAsk = true,
}: {
  /** The conversation so far. */
  initial: TutorMessage[];
  send: TutorSend;
  /** What is being studied: named on a worksheet the tutor offers. */
  concept?: string | null;
  /** Offer "This is for graded work" (a lesson's tutor). */
  gradedOption?: boolean;
  /** A math or science chat: the question box has the formula editor and symbols, and shows the question as it reads. */
  formulas?: boolean;
  /** What an empty conversation says. */
  intro?: string;
  /** The goal being studied: goals the tutor suggests are started from it. */
  slug: string;
  onGoalStarted: () => void;
  onOpenGoal: (slug: string) => void;
  /** The tutor offered a worksheet and the learner took it up (WS5): open the form on it. Absent where this lesson's concept can't have one. */
  onWorksheet?: (offer: OfferedWorksheet) => void;
  open: boolean;
  onClose: () => void;
  /** Keep a reply in the notebook, under the question it answered. */
  onKeep?: (question: string, reply: string, about: string | null) => Promise<void>;
  quote: string | null;
  /** The quote is a problem put to the tutor from its card, not a highlighted passage. */
  quoteIsProblem?: boolean;
  onClearQuote: () => void;
  onRestoreQuote: (q: string) => void;
  /** The panel's name. */
  title?: string;
  /** What a reply costs, where it isn't a lesson tutor's. */
  estimate?: Estimate | null;
  /** Goals it suggests are started here, not from the goal being studied (the advisor's): the goals already there, and how one is started. */
  goalsFrom?: { started: { title: string; slug: string }[]; start: (g: { title: string; why: string }) => Promise<unknown> };
  /** The conversation is kept: Start over clears it. */
  onClear?: () => Promise<void>;
  /** A question can be sent (false: no model to answer it). */
  canAsk?: boolean;
}) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // A new highlight: the question box is where the learner types next, also when the drawer was already open.
  useEffect(() => {
    if (quote && open) inputRef.current?.focus();
  }, [quote, open]);
  const costs = useActionEstimates();
  const own = useStartedGoals(goalsFrom ? "" : slug);
  const started = goalsFrom?.started ?? own.started;
  const [messages, setMessages] = useState(initial);
  const [question, setQuestion] = useState("");
  /** A formula is being written in the question box's editor. */
  const [writing, setWriting] = useState(false);
  const [graded, setGraded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Replies kept in the notebook, by their place in the conversation.
  const [kept, setKept] = useState<Set<number>>(new Set());
  async function keep(i: number) {
    const reply = messages[i];
    const asked = messages[i - 1];
    if (!reply?.text || !onKeep) return;
    setKept((k) => new Set(k).add(i));
    try {
      const q = asked?.role === "user" ? quoted(asked.text) : { rest: "", quote: null };
      // What was shown is what is kept: the goal lines became buttons and the artwork lines pictures, and aren't part of the note.
      await onKeep(q.rest, replyParts(reply.text).rest || reply.text, q.quote);
    } catch (e) {
      setKept((k) => {
        const next = new Set(k);
        next.delete(i);
        return next;
      });
      setError(`Couldn't keep it in your notebook: ${(e as Error).message}`);
    }
  }
  const endRef = useRef<HTMLDivElement | null>(null);
  // A block body: newer browsers return a Promise from scrollIntoView, and an effect must return
  // nothing or a cleanup function (React crashes on anything else).
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, open]);

  async function ask() {
    // With a highlighted passage, an empty box means "explain this".
    const q = question.trim() || (quote ? (quoteIsProblem ? "Can you help me get started on this problem?" : "Can you explain this?") : "");
    const aboutProblem = !!quote && quoteIsProblem;
    if (!q) return;
    const about = quote;
    const typed = question;
    onClearQuote();
    setQuestion("");
    setBusy(true);
    setError(null);
    const shown = about ? `${q}\n\n${about.split("\n").map((l) => `> ${l}`).join("\n")}` : q;
    const base = [...messages, { role: "user" as const, text: shown, ts: "" }];
    setMessages([...base, { role: "assistant", text: "", ts: "" }]);
    let text = "";
    try {
      await send(
        q,
        (d) => {
          setChecking(false);
          text += d;
          setMessages([...base, { role: "assistant", text, ts: "" }]);
        },
        { graded, onChecking: () => setChecking(true), quote: about, problem: aboutProblem, history: messages },
      );
    } catch (e) {
      setError((e as Error).message);
      setMessages(messages);
      // The reply that failed is gone, and with it anything said about keeping it.
      setKept((k) => new Set([...k].filter((n) => n < messages.length)));
      // Nothing was sent: put the question and the passage back.
      setQuestion(typed);
      if (about) onRestoreQuote(about);
    } finally {
      setBusy(false);
      setChecking(false);
    }
  }

  const placeholder = quote ? (quoteIsProblem ? "Where are you stuck? (or just send, for a way to start)" : "What do you want to know about it? (or just send)") : "Ask a question…";
  // Enter sends (not while a key is held down: the Enter that put a formula into the box is not also a Send).
  const sendOnEnter = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.repeat && !busy && !writing) {
      e.preventDefault();
      if (canAsk) void ask();
    }
  };
  // A formula still being written isn't in the question yet: it is put in, or cancelled, before the question goes.
  const sendButton = (
    <button type="button" className="btn small" disabled={!canAsk || busy || writing || (!question.trim() && !quote)} {...(writing ? { title: "Insert the formula into your question first, or cancel it" } : {})} onClick={() => void ask()}>
      Send
    </button>
  );
  if (!open) return null;
  return (
    <aside className="tutor" aria-label={title}>
      <div className="head-row">
        <h2>{title}</h2>
        {/* (Not while a reply is coming: it would bring the conversation back.) */}
        {onClear && messages.length > 0 && !busy && (
          <ConfirmButton className="link tutor-clear" ask="Clear this conversation? Goals you started stay." yes="Clear it" onConfirm={() => void onClear().then(() => setMessages([]), (e: Error) => setError(e.message))}>
            Start over
          </ConfirmButton>
        )}
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="tutor-log">
        {messages.length === 0 && <p className="hint">{intro}</p>}
        {messages.map((m, i) => (
          <div key={i} className={`bubble ${m.role}`}>
            {m.text ? (
              m.role === "user" && quoted(m.text).quote ? (
                <>
                  <MathText text={quoted(m.text).rest} />
                  <blockquote className="asked-about"><MathText text={quoted(m.text).quote!} /></blockquote>
                </>
              ) : (
                <>
                  <MathText text={m.role === "assistant" ? replyParts(m.text, busy && i === messages.length - 1).rest : m.text} />
                  {/* Works of art the tutor named are looked up and shown (D89), once the reply has finished: a name half written would be looked up as it is. */}
                  {m.role === "assistant" && !(busy && i === messages.length - 1) && <TutorArtworks works={replyParts(m.text).works} />}
                  {/* Goals the tutor suggested, once the reply has finished: each can be started as a goal of its own (D67). */}
                  {m.role === "assistant" && !(busy && i === messages.length - 1) && (
                    <SuggestedGoals
                      fromSlug={slug}
                      goals={replyParts(m.text).goals}
                      started={started}
                      onStarted={(now) => {
                        own.setStarted(now);
                        onGoalStarted();
                      }}
                      onOpenGoal={onOpenGoal}
                      {...(goalsFrom ? { start: async (g: { title: string; why: string }) => (await goalsFrom.start(g), []) } : {})}
                    />
                  )}
                  {/* A worksheet the tutor offered (WS5): the button opens the form on it, where the cost is shown before anything is made. */}
                  {m.role === "assistant" && onWorksheet && !(busy && i === messages.length - 1) && replyParts(m.text).sheet && (
                    <ul className="tutor-goals" aria-label="Worksheet">
                      <li>
                        <span>
                          <strong>{replyParts(m.text).sheet!.title || "Worksheet"}</strong>
                          <span className="hint">{replyParts(m.text).sheet!.count} problems on “{concept}”, each checked before you see it.</span>
                        </span>
                        <button type="button" className="btn small" onClick={() => onWorksheet(replyParts(m.text).sheet!)}>Make worksheet…</button>
                      </li>
                    </ul>
                  )}
                  {/* Only a reply that has finished: one still being written would be kept as a fragment. */}
                  {m.role === "assistant" && onKeep && i > 0 && !(busy && i === messages.length - 1) && (
                    <button type="button" className="link keep-reply" disabled={kept.has(i)} onClick={() => void keep(i)}>
                      {kept.has(i) ? "Kept in your notebook" : "Keep in notebook"}
                    </button>
                  )}
                </>
              )
            ) : (
              <span className="muted thinking">{checking ? "Checking the reply" : "Thinking"}</span>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {error && <p className="error-text">{error}</p>}
      {quote && (
        <div className="asking-about">
          <div className="asking-about-head">
            <span className="hint">Asking about</span>
            <button type="button" className="icon-btn small" aria-label="Remove" title="Don't ask about this" onClick={onClearQuote}>×</button>
          </div>
          {/* Read as it is on the page, formulas drawn; a long one scrolls in its box. */}
          <blockquote className="asked-about"><MathText text={quote} /></blockquote>
        </div>
      )}
      {formulas ? (
        // A math or science chat: the box, then the formula tools, the cost and Send in one row under it.
        <div className="tutor-input with-formulas">
          <WorkedAnswer
            compact
            rows={2}
            max={QUESTION_MAX}
            value={question}
            onChange={setQuestion}
            boxRef={inputRef}
            label="Your question"
            placeholder={placeholder}
            onKeyDown={sendOnEnter}
            onWriting={setWriting}
            beside={
              <>
                <ActionCost estimate={estimate !== undefined ? estimate : costs?.tutor} per="a reply" />
                {sendButton}
              </>
            }
          />
        </div>
      ) : (
        // The same composer without the formula tools: the box, then the cost and Send under it at the end.
        <div className="tutor-input">
          <textarea rows={2} ref={inputRef} value={question} maxLength={QUESTION_MAX} placeholder={placeholder} onChange={(e) => setQuestion(e.target.value)} onKeyDown={sendOnEnter} />
          <div className="composer-row">
            <div className="composer-send">
              <ActionCost estimate={estimate !== undefined ? estimate : costs?.tutor} per="a reply" />
              {sendButton}
            </div>
          </div>
        </div>
      )}
      {gradedOption && <label className="check graded-switch">
        <input type="checkbox" checked={graded} onChange={(e) => setGraded(e.target.checked)} />
        <span>
          This is for graded work <em>— the tutor gives feedback and guiding questions, never the answer; noted in your journal</em>
        </span>
      </label>}
    </aside>
  );
}
