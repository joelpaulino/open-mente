import { useState } from "react";
import * as api from "./api.ts";
import type { DueCard } from "./api.ts";
import { MathText } from "./MathText.tsx";

/** Flashcard reviews: a lesson's warm-up, or a concept's due cards from its row on the goal's page (T4). `doneTitle`: what the end says. */
export function Reviews({ slug, cards, onDone, doneTitle = "Warm-up done" }: { slug: string; cards: DueCard[]; onDone: () => void; doneTitle?: string }) {
  const [queue, setQueue] = useState(cards);
  const [flipped, setFlipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const card = queue[0];

  async function rate(rating: 1 | 2 | 3 | 4) {
    if (!card) return;
    setBusy(true);
    try {
      await api.reviewCard(slug, card.id, rating);
      setQueue(queue.slice(1));
      setDone(done + 1);
      setFlipped(false);
    } finally {
      setBusy(false);
    }
  }

  if (!card) {
    return (
      <div className="panel">
        <h2>{doneTitle}</h2>
        <p className="muted">{done} card{done === 1 ? "" : "s"} reviewed. Spacing these out is what makes them stick.</p>
        <div className="actions"><button type="button" className="btn" onClick={onDone}>Continue</button></div>
      </div>
    );
  }
  return (
    <div className="panel flashcard">
      <div className="head-row">
        <span className="badge muted">Review {done + 1} of {done + queue.length}</span>
        <button type="button" className="btn ghost small" onClick={onDone}>Skip the rest</button>
      </div>
      <MathText text={card.front} className="card-face" />
      {flipped ? (
        <>
          <div className="card-back"><MathText text={card.back} /></div>
          <p className="hint">How well did you remember it?</p>
          <div className="actions ratings">
            {([[1, "Forgot"], [2, "Hard"], [3, "Good"], [4, "Easy"]] as const).map(([r, label]) => (
              <button key={r} type="button" className={`btn ${r === 3 ? "" : "secondary"}`} disabled={busy} onClick={() => void rate(r)}>{label}</button>
            ))}
          </div>
        </>
      ) : (
        <div className="actions"><button type="button" className="btn" onClick={() => setFlipped(true)}>Show answer</button></div>
      )}
    </div>
  );
}
