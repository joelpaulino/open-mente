import type { Estimate, UsageTotals } from "./api.ts";
import { formatTokens, formatUsd } from "./api.ts";
import { costText, modelsText } from "./CostEstimate.tsx";

/** What each feature is called on the Usage page and in the per-feature lines (U2). */
export const FEATURE_LABEL: Record<string, string> = {
  fields: "Sorting concepts and writing syllabi",
  standing_exam: "Standing exams",
  original_work: "Original work",
  connections: "Connection questions",
  transcript: "Tutor's notes",
  library: "Suggesting resources",
  vetting: "Assessing resources",
  source_check: "Checking questions against your resources",
  teach_back: "Teach-back",
};

const amount = (t: UsageTotals) =>
  `${formatTokens(t.tokens)} tokens${t.unpricedCalls < t.calls ? ` · ${formatUsd(t.costUsd)}${t.unpricedCalls > 0 ? " + calls without a price" : ""}` : ""}`;

/** "Model use for standing so far: 45k tokens · $0.02 — sorting…: 30k tokens · $0.01; …" */
export function FeatureUsageLine({ what, usage }: { what: string; usage: { total: UsageTotals; byFeature: Record<string, UsageTotals> } | undefined }) {
  if (!usage || usage.total.calls === 0) return null;
  const parts = Object.entries(usage.byFeature);
  return (
    <p className="hint usage-inline feature-usage">
      Model use for {what} so far: <strong>{amount(usage.total)}</strong>
      {parts.length > 1 && <> ({parts.map(([f, t]) => `${(FEATURE_LABEL[f] ?? f).toLowerCase()}: ${amount(t)}`).join("; ")})</>}. The full breakdown is on the Usage page.
    </p>
  );
}

/** The small "≈ $0.01–0.03" (or "~20k tokens" without a price) next to a button that spends tokens; tokens and models in the tooltip. */
export function EstimateNote({ estimate, per }: { estimate: Estimate | null | undefined; per?: string }) {
  if (!estimate) return null;
  return <span className="hint estimate-note" title={modelsText(estimate)}>{costText(estimate, per)}</span>;
}
