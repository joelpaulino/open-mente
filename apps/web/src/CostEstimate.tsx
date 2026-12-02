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

/**
 * The short estimate shown next to an action (D21: inline but small), for the models that would do it:
 * "~20k–60k tokens, ≈ $0.03–0.09" with priced models; tokens only with models on this computer
 * (they cost nothing) or when a price is unknown.
 */
export function costText(e: Estimate, per = ""): string {
  const each = per ? ` ${per}` : "";
  if (!e.costUsd) return `${tokenRange(e.tokens)}${each} (no price for ${e.unpriced.join(", ")})`;
  if (e.costUsd[1] === 0) return `${tokenRange(e.tokens)}${each}`;
  return `${tokenRange(e.tokens)}, ≈ ${formatUsdRange(e.costUsd)}${each}`;
}

/** "With anthropic/claude-haiku-5-5": which models an estimate is for (a tooltip). */
export function modelsText(e: Estimate): string {
  const refs = [...new Set(Object.values(e.models).filter(Boolean))];
  return refs.length ? `With ${refs.join(", ")}` : "";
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
      {remaining ? "Finishing this plan" : "Completing this plan"}: {tokenRange(r.tokens)} over about {sessions} sessions
      {r.costUsd ? (r.costUsd[1] === 0 ? "" : <>, <strong>≈ {formatUsdRange(r.costUsd)}</strong> with your models</>) : ` (no price for ${r.unpriced.join(", ")})`}.
      {!r.calibrated && " A rough first estimate; it sharpens as you study."}
    </p>
  );
}
