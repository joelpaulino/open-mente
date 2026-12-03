import { AsyncLocalStorage } from "node:async_hooks";
import type { Role } from "../config.ts";

/** What a model call was for. Shown on the Usage page; also the unit estimates are built from. */
export const PURPOSES = ["plan", "lesson", "practice", "grade", "diagnose", "answer_check", "tutor", "integrity", "standing", "transcript", "sources", "goals", "handwriting", "checks", "test"] as const;
export type Purpose = (typeof PURPOSES)[number];

/**
 * Which feature a call served, beyond the kind of job (U2). A standing exam writes questions and
 * grades answers like any practice does; the feature is what lets Usage say what the exam cost.
 * Unset = core learning (plans, sessions, practice, assessments).
 */
export const FEATURES = ["fields", "standing_exam", "original_work", "connections", "transcript", "library", "vetting", "source_check", "teach_back"] as const;
export type Feature = (typeof FEATURES)[number];

/** Attribution for the model calls made inside `withUsage`. Nested scopes merge over outer ones. */
export interface UsageScope {
  purpose?: Purpose;
  feature?: Feature;
  role?: Role;
  goalId?: string;
  sessionId?: string;
  /** Started by the gateway (scheduled preparation), not by the learner. */
  background?: boolean;
}

/** One finished (or failed) model call, as measured by `streamText`. */
export interface ModelCallRecord extends UsageScope {
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  durationMs: number;
  status: "ok" | "error" | "cancelled";
  /** Not the first model in the chain: an earlier one failed. */
  fallback: boolean;
}

export type UsageRecorder = (record: ModelCallRecord) => void;

const storage = new AsyncLocalStorage<UsageScope>();
let recorder: UsageRecorder | null = null;

export function withUsage<T>(scope: UsageScope, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...scope }, fn);
}

export function currentUsageScope(): UsageScope {
  return storage.getStore() ?? {};
}

/** Where `streamText` sends call records. One per process (the gateway's ledger); null turns recording off. */
export function setUsageRecorder(r: UsageRecorder | null): void {
  recorder = r;
}

export function recordModelCall(record: ModelCallRecord): void {
  if (!recorder) return;
  try {
    recorder(record);
  } catch (err) {
    // Bookkeeping must never break a learner's action.
    console.error(`[usage] couldn't record a model call: ${(err as Error).message}`);
  }
}
