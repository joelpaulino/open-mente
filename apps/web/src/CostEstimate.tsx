import { useEffect, useState } from "react";
import * as api from "./api.ts";
import type { Estimate, GoalEstimate } from "./api.ts";
import { formatTokens, formatUsdRange } from "./api.ts";

/** "~20k–60k tokens" or "~20k tokens". */
export function tokenRange([lo, hi]: [number, number]): string {
  const a = formatTokens(lo);
  const b = formatTokens(hi);
  return a === b ? `~${a} tokens` : `~${a}–${b} tokens`;
}

/** The estimate has a price to show (priced models; not models on this computer, which cost nothing). */
const priced = (e: Estimate): e is Estimate & { costUsd: [number, number] } => !!e.costUsd && e.costUsd[1] > 0;

/**
 * The short estimate shown next to an action (D21: inline but small), for the models that would do it:
 * the cost when there is one ("≈ $0.03–0.09", tokens in the tooltip), otherwise tokens ("~20k–60k
 * tokens": models on this computer, or a model without a known price).
 */
export function costText(e: Estimate, per = ""): string {
  const each = per ? ` ${per}` : "";
  if (priced(e)) return `≈ ${formatUsdRange(e.costUsd)}${each}`;
  if (!e.costUsd) return `${tokenRange(e.tokens)}${each} (no price for ${e.unpriced.join(", ")})`;
  return `${tokenRange(e.tokens)}${each}`;
}

/** The tooltip: tokens when the text shows a cost, and which models the estimate is for. */
export function modelsText(e: Estimate): string {
  const refs = [...new Set(Object.values(e.models).filter(Boolean))];
  const models = refs.length ? `with ${refs.join(", ")}` : "";
  const text = priced(e) ? `${tokenRange(e.tokens)} ${models}` : models ? `With ${refs.join(", ")}` : "";
  return text.trim();
}

/** An estimate as a small inline note with its tooltip. */
export function CostHint({ estimate, per, strong = false }: { estimate: Estimate; per?: string; strong?: boolean }) {
  const text = costText(estimate, per);
  return <span className="hint" title={modelsText(estimate)}>{strong ? <strong>{text}</strong> : text}</span>;
}

/** A goal's estimates; reloads when `version` changes (e.g. after a plan is built). */
export function useGoalEstimate(slug: string, version: unknown): GoalEstimate | null {
  const [estimate, setEstimate] = useState<GoalEstimate | null>(null);
  useEffect(() => {
    let live = true;
    api
      .getEstimate(slug)
      .then((e) => live && setEstimate(e))
      .catch(() => live && setEstimate(null));
    return () => {
      live = false;
    };
  }, [slug, version]);
  return estimate;
}

/** "Completing this plan: ~2.4M tokens over 30–40 sessions, ≈ $4–7 with your models." */
export function RoadmapCost({ estimate, remaining }: { estimate: GoalEstimate | null; remaining?: boolean }) {
  const r = estimate?.roadmap;
  if (!r || r.sessions[1] === 0) return null;
  const sessions = r.sessions[0] === r.sessions[1] ? `${r.sessions[0]}` : `${r.sessions[0]}–${r.sessions[1]}`;
  return (
    <p className="hint roadmap-cost">
      {remaining ? "Finishing this plan" : "Completing this plan"}: about {sessions} sessions,{" "}
      {priced(r) ? (
        <strong title={modelsText(r)}>≈ {formatUsdRange(r.costUsd)} with your models</strong>
      ) : (
        <span title={modelsText(r)}>{tokenRange(r.tokens)}{r.costUsd ? "" : ` (no price for ${r.unpriced.join(", ")})`}</span>
      )}
      .
      {!r.calibrated && " A rough first estimate; it sharpens as you study."}
    </p>
  );
}
