import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { TranscriptFact } from "./api.ts";
import type { StandingDiversity, StandingGap } from "./api.ts";
import type { ExamReady, StandingEntry, StandingExamView, StandingRung, StandingState, StandingSubfield } from "./api.ts";
import type { StandingExamStart } from "./StandingExam.tsx";
import { Connections } from "./Connections.tsx";
import { EstimateNote, FeatureUsageLine } from "./FeatureUsage.tsx";
import type { Estimate } from "./api.ts";

const entryMastered = (e: StandingEntry) => e.mastered;

function Rung({ rung, open }: { rung: StandingRung; open: boolean }) {
  const covered = rung.entries.filter((e) => e.concepts.length > 0).length;
  const mastered = rung.masteredCount;
  return (
    <details className="rung" open={open}>
      <summary>
        <strong>{rung.name}</strong>
        {rung.met && <span className="badge ok">met</span>}
        <span className="muted">
          {mastered} of {rung.entries.length} mastered{covered > mastered ? ` · ${covered - mastered} in your goals` : ""}
        </span>
      </summary>
      <p className="muted rung-capability">{rung.capability}</p>
      <ul className="rung-entries">
        {rung.entries.map((e) => {
          const state = entryMastered(e) ? "mastered" : e.concepts.length ? "planned" : "open";
          return (
            <li key={e.id} className={state}>
              <span className="entry-mark" aria-label={state === "mastered" ? "Mastered" : state === "planned" ? "In your goals" : "Not yet in your goals"}>
                {state === "mastered" ? "✓" : state === "planned" ? "◐" : "·"}
              </span>
              <span>
                {e.text}
                {e.concepts.map((c) => (
                  <span key={c.id} className="tag" title={`From your goal: ${c.goalSlug}${c.coverage === "part" ? " — covers part of this" : ""}`}>
                    {c.mastered ? "✓ " : ""}
                    {c.title}
                    {c.coverage === "part" ? " (part)" : ""}
                  </span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function StandingBadge({ s }: { s: StandingSubfield }) {
  const st = s.standing!;
  const top = Math.max(st.held, st.examined ?? -1);
  if (top < 0) return <span className="badge muted">no rung yet</span>;
  const examined = st.examined !== null && st.examined >= st.held;
  return (
    <>
      <span className={`badge ${examined ? "ok" : "soft"}`}>
        {s.rungs![top]!.name} · {examined ? "examined" : "provisional"}
      </span>
      {st.rusty && <span className="badge muted" title="Your practice has faded below this rung. Reviews bring it back.">rusty</span>}
    </>
  );
}

function ExamRow({ s, ready, latest, estimate, onExam }: { s: StandingSubfield; ready: ExamReady | undefined; latest: Omit<StandingExamView, "items"> | undefined; estimate: Estimate | undefined; onExam: (x: StandingExamStart) => void }) {
  if (latest && (latest.status === "open" || latest.status === "grading")) {
    return (
      <div className="exam-row">
        <span>{latest.kind === "original_work" ? `Your original work for ${latest.rungName} is open.` : `A standing exam for ${latest.rungName} is open.`}</span>
        <button type="button" className="btn small" onClick={() => onExam({ id: latest.id })}>{latest.kind === "original_work" ? "Continue the work" : "Continue the exam"}</button>
      </div>
    );
  }
  if (ready && ready.rung !== null) {
    return (
      <div className="exam-row">
        <span>
          {ready.originalWork
            ? `Confirm ${ready.name}: one open problem that needs original work, with a week to hand it in.`
            : `Confirm ${ready.name}: a timed, closed-book exam over this rung's syllabus.`}
        </span>
        <button type="button" className="btn small" onClick={() => onExam({ subfieldId: s.id, subfieldName: s.name, rungName: ready.name, originalWork: ready.originalWork, estimate: estimate ?? null })}>
          {ready.originalWork ? "Start the original work" : "Take the standing exam"}
        </button>
        <EstimateNote estimate={estimate} />
      </div>
    );
  }
  return ready && s.standing && s.standing.held >= 0 ? <p className="muted exam-row">{ready.reason}</p> : null;
}

/** What separates you from the next rung, and a goal for it in one click (K5). */
function NextRung({ s, gap, onGoal }: { s: StandingSubfield; gap: StandingGap | undefined; onGoal: (slug: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!gap || gap.entries.length === 0) return null;
  const uncovered = gap.entries.filter((e) => !e.inGoals).length;
  return (
    <div className="exam-row next-rung">
      <span>
        <strong>Next: {gap.rungName}.</strong> {gap.needed} more syllabus {gap.needed === 1 ? "entry" : "entries"} to master, out of {gap.entries.length} still open
        {uncovered > 0 ? ` (${uncovered} of those ${uncovered === 1 ? "isn't" : "aren't"} in any of your goals yet).` : " (all in your goals already)."}
        {error && <span className="error-text"> {error}</span>}
      </span>
      {uncovered > 0 && (
        <button
          type="button"
          className="btn secondary small"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            api.createNextRungGoal(s.id).then((g) => onGoal(g.slug), (e: Error) => {
              setError(e.message);
              setBusy(false);
            });
          }}
        >
          {busy ? "Creating…" : `Plan a goal for ${gap.rungName}`}
        </button>
      )}
    </div>
  );
}

/** What you've studied this subfield from (N3). A network of one kind of source is a weak one. */
function StudiedFrom({ d }: { d: StandingDiversity | undefined }) {
  if (!d || d.kinds.length === 0) return null;
  return (
    <p className={`studied-from${d.single ? " single" : ""}`}>
      <span className="muted">Studied from: {d.kinds.map((k) => `${k.label} (${k.count})`).join(", ")}.</span>
      {d.single && (
        <span>
          {" "}
          One kind of resource so far.{" "}
          {d.kinds[0]!.kind === "lesson"
            ? "Add a book, paper or video to this goal's resources and assign it as a reading, or answer a connection question."
            : d.kinds[0]!.kind === "link"
              ? "Study it directly too: a session on one of its concepts, or one of your resources."
              : "Try a different kind too: another of your resources, or a connection question."}
        </span>
      )}
    </p>
  );
}

function Subfield({ s, ready, latest, gap, diversity, examEstimate, onExam, onGoal }: { s: StandingSubfield; ready: ExamReady | undefined; latest: Omit<StandingExamView, "items"> | undefined; gap: StandingGap | undefined; diversity: StandingDiversity | undefined; examEstimate: Estimate | undefined; onExam: (x: StandingExamStart) => void; onGoal: (slug: string) => void }) {
  // Open the rungs your goals touch; if none yet, the first one, so the ladder isn't all closed.
  const anyCovered = !!s.rungs?.some((r) => r.entries.some((e) => e.concepts.length));
  return (
    <div className="panel subfield">
      <div className="subfield-head">
        <h3>{s.name}</h3>
        <span className="badge muted">{s.ladder.name} ladder</span>
        {s.standing && s.rungs && <StandingBadge s={s} />}
        <span className="muted">{s.conceptCount} concept{s.conceptCount === 1 ? "" : "s"} in your goals</span>
      </div>
      <ExamRow s={s} ready={ready} latest={latest} estimate={examEstimate} onExam={onExam} />
      <NextRung s={s} gap={gap} onGoal={onGoal} />
      <StudiedFrom d={diversity} />
      {s.rungs ? s.rungs.map((r, i) => <Rung key={r.rung} rung={r} open={r.entries.some((e) => e.concepts.length) || (i === 0 && !anyCovered)} />) : <p className="muted">The syllabus for this subfield hasn't been written yet.</p>}
    </div>
  );
}

const FACT_KIND: Record<TranscriptFact["kind"], string> = { mistake: "Recurring mistake", works: "What works", prefers: "Prefers", note: "Note" };

/** What a field's tutor has noted about you (K4): every note with its source, and a way to delete it. */
function TranscriptPanel({ title, facts, onDelete }: { title: string; facts: TranscriptFact[]; onDelete: (id: number) => void }) {
  if (facts.length === 0) return null;
  return (
    <details className="panel transcript">
      <summary>
        <strong>{title}</strong> <span className="muted">{facts.length} note{facts.length === 1 ? "" : "s"}</span>
      </summary>
      <ul>
        {facts.map((f) => (
          <li key={f.id}>
            <span>
              <span className="tag">{FACT_KIND[f.kind]}</span> {f.text}
              <span className="muted fact-source">
                {" "}
                {new Date(f.createdAt).toLocaleDateString()}
                {f.goalStatement ? ` · from a session on “${f.goalStatement}”` : ""}
              </span>
            </span>
            <button type="button" className="btn ghost small" onClick={() => onDelete(f.id)} aria-label={`Delete note: ${f.text}`}>Delete</button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Your fields, the ladder for each subfield, and what each rung means (K1, DESIGN §13a). */
export function Standing({ onExam, onGoal }: { onExam: (x: StandingExamStart) => void; onGoal: (slug: string) => void }) {
  const [state, setState] = useState<StandingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [facts, setFacts] = useState<TranscriptFact[]>([]);
  useEffect(() => void api.getTranscript().then(setFacts).catch(() => {}), []);
  const removeFact = (id: number) => void api.deleteTranscriptFact(id).then(setFacts).catch((e: Error) => setError(e.message));

  const load = () =>
    api
      .getStanding()
      .then((s) => {
        setState(s);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => void load(), []);
  // While the gateway is sorting and writing syllabi, check back every few seconds.
  // An interval, not a timeout per answer: a failed check mustn't stop the polling.
  const running = !!state?.prepare.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [running]);

  const pending = state ? state.pending.untagged + state.pending.unmapped + state.pending.noSyllabus : 0;
  const start = () => {
    setError(null);
    api.prepareStanding().then(setState).catch((e: Error) => setError(e.message));
  };

  return (
    <section className="page standing">
      <div className="page-head">
        <h1>Standing</h1>
        <p className="lede">
          Your level in each field, on a ladder people recognise: from high-school student to researcher, or the scale a field already uses (CEFR for languages, graded
          exams for music). Each rung's syllabus comes from real curricula; your standing comes from what you've mastered.
        </p>
      </div>

      {error && <p className="alert error" role="alert">{error}</p>}
      {state?.prepare.error && !state.prepare.running && (
        <p className="alert error" role="alert">Sorting stopped: {state.prepare.error}</p>
      )}
      {!state && !error && <p className="muted thinking">Loading</p>}

      {state && state.prepare.running && <p className="muted thinking" role="status">Sorting your concepts into fields and writing syllabi</p>}
      {state && !state.prepare.running && pending > 0 && (
        <div className="panel">
          <p>
            {state.pending.untagged > 0
              ? `${state.pending.untagged} concept${state.pending.untagged === 1 ? " isn't" : "s aren't"} sorted into fields yet.`
              : "Some syllabi aren't finished yet."}{" "}
            This uses your planner model: one call per goal, one per new subfield.
          </p>
          <div className="actions">
            <button type="button" className="btn" onClick={start}>{state.prepare.error ? "Try again" : "Sort them now"}</button>
            <EstimateNote estimate={state.estimates?.sorting} />
          </div>
        </div>
      )}

      {state && state.fields.length === 0 && pending === 0 && <p className="muted">Approve a roadmap and its concepts will appear here, sorted into fields.</p>}

      {state && state.text.length > 0 && (
        <div className="panel standing-text">
          {state.text.map((t) => (
            <div key={t.field}>
              <h2>{t.headline}</h2>
              <p>{t.summary}</p>
              {t.rusty && <p className="muted">{t.rusty}</p>}
              <ul>
                {t.details.map((d) => <li key={d}>{d}</li>)}
              </ul>
            </div>
          ))}
          <p className="muted">
            Computed from your mastery, never by a model. Provisional: from your practice; examined: confirmed by a standing exam. A rung is met when 80% of its syllabus is
            mastered and every rung below it is met.
            {state.exams.calibration.examined > 0 &&
              ` Standing exams passed: ${state.exams.calibration.passed} of ${state.exams.calibration.examined}${state.exams.calibration.examined >= 3 && state.exams.calibration.passed / state.exams.calibration.examined < 0.7 ? " — provisional standing may be generous for you; keep practising before the next exam." : "."}`}
          </p>
        </div>
      )}

      {state && state.fields.length > 0 && (
        <p className="muted">
          ✓ mastered · ◐ in your goals · “(part)”: the concept covers part of the entry. An entry counts as mastered when a concept covering all of it is mastered, or when two or more
          concepts covering parts of it are.
        </p>
      )}

      {state?.fields.map((f) => (
        <div key={f.field} className="section">
          <h2>{f.field}</h2>
          {f.subfields.map((s) => <Subfield key={s.id} s={s} ready={state.exams.ready[s.id]} latest={state.exams.latest[s.id]} gap={state.gaps[s.id]} diversity={state.diversity[s.id]} examEstimate={state.estimates?.exam[s.id]} onExam={onExam} onGoal={onGoal} />)}
          <TranscriptPanel title={`What your ${f.field} tutor has noted about you`} facts={facts.filter((x) => x.field === f.field)} onDelete={removeFact} />
        </div>
      ))}
      <Connections />
      <FeatureUsageLine what="standing, exams, connections and your tutors' notes" usage={state?.usage} />

      {/* Notes for a field with no goals left stay visible (and deletable): they'd be used again if you came back to it. */}
      {[...new Set(facts.map((x) => x.field).filter((f): f is string => f !== null && !(state?.fields ?? []).some((v) => v.field === f)))].map((f) => (
        <TranscriptPanel key={f} title={`What your ${f} tutor has noted about you`} facts={facts.filter((x) => x.field === f)} onDelete={removeFact} />
      ))}
      <TranscriptPanel title="What every tutor knows about how you learn" facts={facts.filter((x) => x.field === null)} onDelete={removeFact} />
      {facts.length > 0 && (
        <p className="muted">
          Your tutors use these notes, with your standing, to pitch lessons and answers. Grading never sees them. They're written after sessions from what you did and said; delete any you don't want
          used.
        </p>
      )}
    </section>
  );
}
