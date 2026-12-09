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
  if (priced(e)) return `${tokenRange(e.tokens)} ${models}`.trim();
  return models ? `W${models.slice(1)}` : "";
}

/** An estimate as a small inline note with its tooltip. */
export function CostHint({ estimate, per }: { estimate: Estimate; per?: string }) {
  return <span className="hint" title={modelsText(estimate) || "With your models"}>{costText(estimate, per)}</span>;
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

/** "Completing this plan: about 30–40 sessions, ≈ $4–7 with your models." (tokens on hover; tokens shown without a price) */
export function RoadmapCost({ estimate, remaining }: { estimate: GoalEstimate | null; remaining?: boolean }) {
  const r = estimate?.roadmap;
  if (!r || r.sessions[1] === 0) return null;
  const sessions = r.sessions[0] === r.sessions[1] ? `${r.sessions[0]}` : `${r.sessions[0]}–${r.sessions[1]}`;
  return (
    <p className="hint roadmap-cost">
      {remaining ? "Finishing this plan" : "Completing this plan"}: about {sessions} lessons,{" "}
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

/** What finishing the roadmap would cost, in a few words ("≈ $53–122 to finish"), for a one-line summary. */
export function roadmapCostShort(estimate: GoalEstimate | null): string | null {
  const r = estimate?.roadmap;
  if (!r || r.sessions[1] === 0) return null;
  return `${priced(r) ? `≈ ${formatUsdRange(r.costUsd)}` : tokenRange(r.tokens)} to finish`;
}

export type ActionEstimates = Record<"tutor" | "report" | "handwriting" | "gradePhoto" | "moreChecks" | "grade" | "appeal" | "teach" | "teachAnswer" | "simplify" | "reexplain" | "finish" | "lower" | "sorting" | "session" | "plan", Estimate>;

let actionsCache: { at: number; promise: Promise<ActionEstimates | null> } | null = null;

/**
 * What each kind of action costs with the configured models (GET /api/usage/actions), shared by
 * every button on the page and refreshed after a minute. Null while loading or without a model.
 */
export function useActionEstimates(): ActionEstimates | null {
  const [actions, setActions] = useState<ActionEstimates | null>(null);
  useEffect(() => {
    let live = true;
    if (!actionsCache || Date.now() - actionsCache.at > 60_000) {
      const promise = api.getActionEstimates().catch(() => null);
      actionsCache = { at: Date.now(), promise };
      // Nothing known (no model yet, or too slow to work out): ask again next time rather than for a minute.
      void promise.then((a) => {
        if (!a && actionsCache?.promise === promise) actionsCache = null;
      });
    }
    void actionsCache.promise.then((a) => live && setActions(a));
    return () => {
      live = false;
    };
  }, []);
  return actions;
}

/** After the models change, estimates are worked out again. */
export function invalidateActionEstimates(): void {
  actionsCache = null;
}

/** The estimate for one action, or nothing while it's unknown. */
export function ActionCost({ estimate, per }: { estimate: Estimate | null | undefined; per?: string }) {
  return estimate ? <CostHint estimate={estimate} {...(per ? { per } : {})} /> : null;
}
