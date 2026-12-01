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
  roles?: Partial<Record<"planner" | "tutor" | "grader" | "drill", string>>;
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

/** Read a server-sent-event stream from a POST response, calling onEvent(name, data) per event. */
async function readEvents(res: Response, onEvent: (name: string, data: unknown) => void): Promise<void> {
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    throw new ApiError(data.message ?? `Request failed (${res.status}).`);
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
      const name = /^event: (.+)$/m.exec(frame)?.[1];
      const data = /^data: (.+)$/m.exec(frame)?.[1];
      if (name && data) onEvent(name, JSON.parse(data));
    }
  }
}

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
  sourceText?: string | null;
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
  pack?: string;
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
  milestones: MilestoneView[];
  plan: PlanView | null;
  sources: { id: number; kind: "syllabus" | "exam_spec" | "notes"; title: string; chars: number }[];
}

export interface MilestoneView {
  id: string;
  title: string;
  checkpoint: string;
  conceptIds: string[];
}

export interface ConceptDraft {
  key: string;
  title: string;
  masteryCriteria: string;
  estHours: number;
  pack: string;
  kind: "knowledge" | "skill";
  prereqs: string[];
  anchorRef?: string | null;
  enrichment?: boolean | null;
}

export interface TimeFit {
  studyHours: number;
  totalHours: number;
  weeklyHours: number;
  weeks: number;
  projectedFinish: string;
  deadline: string | null;
  weeksAvailable: number | null;
  requiredWeeklyHours: number | null;
  fit: "no_deadline" | "on_track" | "tight" | "infeasible";
  overcommitted: boolean;
  profileWeeklyHours: number;
}

export interface PlanView {
  id: number;
  status: "draft" | "approved" | "discarded";
  createdAt: string;
  plan: {
    model: string;
    attempts: number;
    feedback?: string | null;
    timeFit: TimeFit;
    draft: {
      summary: string;
      capstone: { description: string; rubric: string[] };
      concepts: ConceptDraft[];
      milestones: { title: string; conceptKeys: string[]; checkpoint: string }[];
      assumptions: string[];
    };
  };
}

export type PlanProgress =
  | { stage: "thinking" }
  | { stage: "writing"; chars: number }
  | { stage: "checking" }
  | { stage: "repairing"; attempt: number; problems: string[] };

export type PlanEvent =
  | { type: "progress"; progress: PlanProgress }
  | { type: "done"; plan: PlanView }
  | { type: "error"; message: string; problems?: string[] };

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

export const setSource = (slug: string, kind: "syllabus" | "exam_spec", text: string) =>
  send<{ source: unknown }>("PUT", `/api/goals/${encodeURIComponent(slug)}/sources`, { kind, text });

export const approvePlan = (slug: string, planId: number) =>
  send<{ plan: PlanView }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/${planId}/approve`, {});

/** Generate a roadmap draft; progress, the finished draft, or an error arrive through onEvent. */
export async function generatePlan(slug: string, feedback: string | null, onEvent: (e: PlanEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/plan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(feedback ? { feedback } : {}),
    ...(signal ? { signal } : {}),
  });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", progress: data as PlanProgress });
    else if (name === "done") onEvent({ type: "done", plan: (data as { plan: PlanView }).plan });
    else if (name === "error") onEvent({ type: "error", ...(data as { message: string; problems?: string[] }) });
  });
}

export const updateGoal = (slug: string, patch: Partial<Omit<GoalInput, "kind" | "sourceText">>) =>
  fetch(`/api/goals/${encodeURIComponent(slug)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) }).then(
    async (res) => {
      const data = (await res.json().catch(() => ({}))) as GoalSummary & { message?: string };
      if (!res.ok) throw new ApiError(data.message ?? `Request failed (${res.status}).`);
      return data;
    },
  );

export const deleteGoal = (slug: string) =>
  fetch(`/api/goals/${encodeURIComponent(slug)}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" }).then(async (res) => {
    const data = (await res.json().catch(() => ({}))) as { trashedTo?: string | null; message?: string };
    if (!res.ok) throw new ApiError(data.message ?? `Request failed (${res.status}).`);
    return data;
  });

export interface AvailableModel {
  ref: string;
  label: string;
  provider: string;
  recommended: boolean;
}

export type Role = "planner" | "tutor" | "grader" | "drill";

export const getRoles = () => call<{ primary: string | null; roles: Partial<Record<Role, string>>; available: AvailableModel[] }>("/api/setup/roles");
export const saveRoles = (roles: Partial<Record<Role, string | null>>) => send<SetupState>("PUT", "/api/setup/roles", roles);

// ---------- practice (math pack) ----------

export interface PracticeItem {
  id: string;
  type: "numeric" | "expression" | "code";
  prompt: string;
  hints: string[];
  difficulty: number;
  variables?: string[];
  starter?: string;
  attempts: { kind: "answer" | "reveal"; response: string | null; correct: boolean; feedback: string | null; ts: string }[];
  firstScore: number | null;
  solution?: string;
  answer?: string;
}

export interface PracticeState {
  goal: { slug: string; statement: string; mode: string };
  concept: ConceptView & { masteryCriteria: string; pack: string };
  supported: boolean;
  items: PracticeItem[];
}

export type PracticeProgress =
  | { stage: "generating"; round: number }
  | { stage: "verifying"; checked: number; total: number }
  | { stage: "rejected"; reason: string };

export interface AttemptResult {
  correct: boolean;
  score: number;
  feedback: string;
  failures?: { test: string; error: string }[];
  counted: boolean;
  item: PracticeItem;
}

export const getPractice = (conceptId: string) => call<PracticeState>(`/api/concepts/${encodeURIComponent(conceptId)}/practice`);
export const attempt = (itemId: string, response: string) => send<AttemptResult>("POST", `/api/items/${encodeURIComponent(itemId)}/attempt`, { response });
export const reveal = (itemId: string) => send<AttemptResult>("POST", `/api/items/${encodeURIComponent(itemId)}/reveal`, {});

export async function generatePractice(
  conceptId: string,
  opts: { count: number; difficulty: number },
  onEvent: (e: { type: "progress"; progress: PracticeProgress } | { type: "done"; items: PracticeItem[]; rejected: number } | { type: "error"; message: string }) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/concepts/${encodeURIComponent(conceptId)}/practice`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(opts),
    ...(signal ? { signal } : {}),
  });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", progress: data as PracticeProgress });
    else if (name === "done") onEvent({ type: "done", ...(data as { items: PracticeItem[]; rejected: number }) });
    else if (name === "error") onEvent({ type: "error", message: (data as { message: string }).message });
  });
}
