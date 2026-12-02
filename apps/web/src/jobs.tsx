import { createContext, useContext } from "react";
import { ActionCost, useActionEstimates } from "./CostEstimate.tsx";

/**
 * Background jobs (D59): preparing a session or building a roadmap happens while the learner keeps
 * using the app. One job at a time, shown in a toast that follows them, with Cancel.
 */
export interface Job {
  kind: "session" | "plan";
  /** The goal it's for. */
  slug: string;
  /** What it's for, in words (the goal, or the concept being studied). */
  what: string;
  state: "running" | "ready" | "failed";
  /** The current stage ("Writing your lesson…"). */
  stage: string;
  /** Why it failed. */
  message: string | null;
  /** Something else was asked for while this was running: the toast says "one at a time" until it ends. */
  nudge: boolean;
}

export interface Jobs {
  job: Job | null;
  /** Build (or redo) a goal's roadmap in the background. `source`: a syllabus or outline to save first. */
  /** False when it didn't start because another job is running (the toast says so). */
  buildPlan: (goal: { slug: string; statement: string; kind: string }, feedback: string | null, source: string | null) => boolean;
}

export const JobsContext = createContext<Jobs>({ job: null, buildPlan: () => false });
export const useJobs = () => useContext(JobsContext);

/** The toast: what's happening, Cancel while it runs; then the way in, or the error and a retry. */
export function JobToast({ job, onOpen, onCancel, onRetry, onDismiss }: { job: Job; onOpen: () => void; onCancel: () => void; onRetry: () => void; onDismiss: () => void }) {
  const session = job.kind === "session";
  // Trying again makes the model calls again (D56): say what that costs.
  const costs = useActionEstimates();
  const title =
    job.state === "running"
      ? session
        ? "Preparing your session"
        : "Building your roadmap"
      : job.state === "ready"
        ? session
          ? "Your session is ready"
          : "Your roadmap draft is ready"
        : session
          ? "Couldn't prepare your session"
          : "Couldn't build your roadmap";
  return (
    <div className={`toast ${job.state}`} role="status">
      <div className="toast-text">
        <strong>{title}</strong>
        <span className="muted toast-what" title={job.what}>{job.what}</span>
        {job.state === "running" && <span className="muted thinking" aria-hidden="true">{job.stage}</span>}
        {job.state === "running" && job.nudge && <span className="hint">One at a time: this finishes first, or cancel it.</span>}
        {job.state === "failed" && <span className="error-text">{job.message ?? "Something went wrong."}</span>}
      </div>
      <div className="toast-actions">
        {job.state === "running" && <button type="button" className="btn ghost small" onClick={onCancel}>Cancel</button>}
        {job.state === "ready" && <button type="button" className="btn small" onClick={onOpen}>{session ? "Start" : "Review"}</button>}
        {job.state === "failed" && <button type="button" className="btn secondary small" onClick={onRetry}>Try again</button>}
        {job.state === "failed" && <ActionCost estimate={session ? costs?.session : costs?.plan} />}
        {job.state !== "running" && <button type="button" className="btn ghost small" onClick={onDismiss}>Dismiss</button>}
      </div>
    </div>
  );
}
