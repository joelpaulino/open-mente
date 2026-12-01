export interface ProviderSummary {
  id: string;
  label: string;
  kind: "api-key" | "local";
  blurb: string;
  keyUrl?: string;
  baseUrl: string;
  hasKey: boolean;
}

export interface SetupState {
  configured: boolean;
  primary: string | null;
  fallbacks: string[];
  providers: ProviderSummary[];
  configError?: string;
}

export interface ModelOption {
  id: string;
  label: string;
  recommended?: boolean;
}

export interface Detection {
  provider: string;
  found: string;
  models?: ModelOption[];
}

export interface Connection {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
}

export class ApiError extends Error {}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(data.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export const getState = () => call<SetupState>("/api/setup/state");
export const detect = () => call<{ detected: Detection[] }>("/api/setup/detect").then((r) => r.detected);
export const listModels = (conn: Connection) => call<{ models: ModelOption[] }>("/api/setup/models", conn).then((r) => r.models);
export const save = (conn: Connection & { model: string; fallbacks?: string[] }) => call<SetupState>("/api/setup/save", conn);

export type TestEvent =
  | { type: "thinking" }
  | { type: "delta"; text: string }
  | { type: "done"; ms: number }
  | { type: "error"; message: string };

/** Streams the verification completion (server-sent events over a POST). */
export async function testModel(
  conn: Connection & { model: string },
  onEvent: (e: TestEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/setup/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(conn),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    onEvent({ type: "error", message: data.message ?? `Request failed (${res.status}).` });
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let split: number;
    while ((split = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const event = /^event: (.+)$/m.exec(frame)?.[1];
      const data = /^data: (.+)$/m.exec(frame)?.[1];
      if (event && data) onEvent({ type: event, ...JSON.parse(data) } as TestEvent);
    }
  }
}

// ---------- learner ----------

export interface Slot {
  weekday: number; // 0 = Sunday
  start: string; // "HH:MM"
  minutes: number;
}

export interface Profile {
  name: string | null;
  language: string;
  timezone: string;
  slots: Slot[];
}

export type GoalKind = "competence" | "course" | "exam" | "skill" | "maintenance";

export interface GoalInput {
  kind: GoalKind;
  statement: string;
  why?: string | null;
  deadline?: string | null;
  weeklyHours: number;
  selfEstimate?: "new" | "some" | "rusty" | "comfortable" | null;
  selfEstimateNote?: string | null;
  targetLevel: "familiar" | "working" | "proficient" | "expert";
  targetNote?: string | null;
  mode: "relaxed" | "strict";
  integrity?: "feedback" | "no_outside_help";
}

export interface Goal extends Required<GoalInput> {
  id: string;
  slug: string;
  language: string;
  status: string;
  createdAt: string;
}

export interface ConceptView {
  id: string;
  title: string;
  status: "mastered" | "in_progress" | "ready" | "locked";
  mastery: { estimate: number | null; confidence: number; evidenceCount: number };
}

export interface GoalSummary {
  goal: Goal;
  concepts: ConceptView[];
  dueCards: number;
  totalCards: number;
  workspace: string;
  workspaceDisplay: string;
}

async function send<T>(method: "PUT" | "POST", path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(data.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export const getProfile = () => call<{ profile: Profile | null }>("/api/profile").then((r) => r.profile);
export const saveProfile = (p: Profile) => send<{ profile: Profile }>("PUT", "/api/profile", p).then((r) => r.profile);
export const listGoals = () => call<{ goals: Goal[] }>("/api/goals").then((r) => r.goals);
export const createGoal = (g: GoalInput) => send<GoalSummary>("POST", "/api/goals", g);
export const getGoal = (idOrSlug: string) => call<GoalSummary>(`/api/goals/${encodeURIComponent(idOrSlug)}`);
export const revealGoal = (slug: string) => send<{ ok: true }>("POST", `/api/goals/${encodeURIComponent(slug)}/reveal`, {});
