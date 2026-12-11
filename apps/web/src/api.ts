import { mathParts } from "./inlineMath.ts";
export interface ProviderSummary {
  id: string;
  label: string;
  kind: "api-key" | "local";
  blurb: string;
  keyUrl?: string;
  /** A local server that may ask for a key of its own. */
  keyOptional?: boolean;
  /** Ollama: how long it keeps a model loaded after each request, as saved ("" for its own setting). Absent: not offered. */
  keepAlive?: string;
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
  /** Ollama's keep_alive; empty: none is sent. */
  keepAlive?: string;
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

/** School grades, kindergarten to 12 (D100). */
export const GRADES = ["K", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"] as const;
export type SchoolGrade = (typeof GRADES)[number];

export interface Profile {
  name: string | null;
  language: string;
  timezone: string;
  slots: Slot[];
  /** A school grade, or none. */
  grade?: SchoolGrade | null;
}

/** One of the people who learn with this app (D99); `current` is the one it is showing. */
export interface LearnerRef {
  id: string;
  name: string | null;
  grade: SchoolGrade | null;
  current: boolean;
}
/** How a learner is named on the page: the one who hasn't given a name is "You". */
export const learnerName = (l: { name: string | null }) => l.name?.trim() || "You";
/** "kindergarten", "grade 4". */
export const gradeLabel = (g: SchoolGrade) => (g === "K" ? "kindergarten" : `grade ${g}`);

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
  /** The grade this goal is taught at, when it isn't the learner's (D100). Null: the learner's. */
  grade?: SchoolGrade | null;
}

export interface Goal extends Required<Omit<GoalInput, "grade">> {
  grade?: SchoolGrade | null;
  /** The grade it is taught at: its own, else its learner's. */
  audienceGrade?: SchoolGrade | null;
  id: string;
  slug: string;
  /** A topic's own goal (H2): the concept of the goal above that it expands. */
  parentConceptId?: string | null;
  /** A research space (RS1): the goal owns its material, and its path is planned from it. */
  space?: boolean;
  /** How deeply you chose to understand a space's material. */
  depth?: "gist" | "conversational" | "working" | "expert" | null;
  language: string;
  status: string;
  createdAt: string;
}

export interface ConceptView {
  id: string;
  title: string;
  /** What the learner can do once it is mastered (math in $...$). */
  masteryCriteria: string;
  pack?: string;
  /** Ids of concepts that must be mastered first. */
  prereqs: string[];
  /** Its pack has verified practice (math, science, programming, …). */
  practice?: boolean;
  /** Placed out by the starting-point check. */
  placed?: boolean;
  /** Strict mode: waiting for this earlier milestone's checkpoint. */
  gatedBy?: string | null;
  /** Beyond the goal's target since it was lowered: kept and studiable, not required (G2b). */
  optional?: boolean;
  /** A whole subject in itself (H3): not taught in this goal's sessions until it has its own roadmap. */
  big?: boolean;
  /** Broken down into its own roadmap (H2): studied there, mastered when that roadmap is. */
  subgoal?: { slug: string; statement: string; planned: boolean; mastered: number; total: number; /** A goal of its own that covers this topic (D96), not a sub-goal made for it. */ shared?: boolean } | null;
  /** The same concept as one in another goal (D93): studied there; its status, score and lessons here are that concept's. */
  sameAs?: { conceptId: string; title: string; goalSlug: string; goalStatement: string } | null;
  status: "mastered" | "in_progress" | "ready" | "locked";
  mastery: { estimate: number | null; confidence: number; evidenceCount: number };
  /** Lessons finished on this concept. */
  lessons: number;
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
  /** The roadmap is approved but nothing has been studied, so it can still be rebuilt. */
  canRebuild: boolean;
  /** A sub-goal's place (H2): the goals above it, top goal first. */
  ancestors?: { slug: string; statement: string }[];
  /** The course document the goal was built with (D97). */
  document?: DocumentInfo | null;
  /** The topics, in other goals, that this goal covers (D96). */
  covers?: { goalSlug: string; goalStatement: string; conceptTitle: string }[];
  /** For a topic's own goal with no roadmap yet: goals the learner already has that could cover the topic instead, those that fit first. */
  fits?: CoverCandidate[];
  /** The tutor was asked which of them fit: by which model, and when. */
  fitsJudged?: { model: string; createdAt: string } | null;
  /** Additions proposed for a higher target, waiting for review (G2). */
  extension?: ExtensionView | null;
  /** Study times missed in the last two weeks (strict goals get a nudge). */
  missed?: { missed: number; scheduled: number; nudge: boolean };
  sources: { id: number; kind: "syllabus" | "exam_spec" | "notes"; title: string; chars: number }[];
}

export interface MilestoneView {
  id: string;
  title: string;
  checkpoint: string;
  conceptIds: string[];
  /** Checkpoint passed, or every concept placed out. */
  passedAt?: string | null;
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
  /** A whole subject in itself: it gets its own roadmap when reached (H3). */
  big?: boolean | null;
  /** The same concept as one of another goal (D93): studied there, not planned again here. */
  sameAs?: { conceptId: string; title: string; goal: string } | null;
  /** A goal of the learner's covers this topic (D96), kept through a rebuild of the roadmap: that goal's slug. */
  coveredBy?: string | null;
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

/** Additions proposed for a higher target (G2), waiting for the learner's review. */
export interface ExtensionView {
  id: number;
  status: "draft" | "approved" | "discarded";
  targetLevel: GoalInput["targetLevel"];
  targetNote: string | null;
  extension: {
    summary: string;
    concepts: ConceptDraft[];
    milestones: { title: string; conceptKeys: string[]; checkpoint: string }[];
    capstone?: { description: string; rubric: string[] } | null;
    assumptions: string[];
  };
  model: string;
  addedHours: number;
  timeFit: TimeFit;
  createdAt: string;
}

export type ExtensionEvent =
  | { type: "progress"; progress: PlanProgress }
  | { type: "done"; extension: ExtensionView }
  | { type: "error"; message: string; problems?: string[] };

/** Raise the target: the planner proposes additions (saved for review; nothing changes yet). */
export async function extendPlan(
  slug: string,
  body: { targetLevel: GoalInput["targetLevel"]; targetNote: string | null; feedback?: string | null },
  onEvent: (e: ExtensionEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/plan/extend`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", progress: data as PlanProgress });
    else if (name === "done") onEvent({ type: "done", extension: (data as { extension: ExtensionView }).extension });
    else if (name === "error") onEvent({ type: "error", ...(data as { message: string; problems?: string[] }) });
  });
}

/** Lowering the target (G2b): what the lower level doesn't need. Nothing changes until applied. */
export interface LowerSuggestion {
  summary: string;
  beyond: { conceptId: string; title: string; reason: string }[];
}
export const suggestLowering = (slug: string, targetLevel: GoalInput["targetLevel"], targetNote: string | null) =>
  send<LowerSuggestion>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/lower`, { targetLevel, targetNote });
export const lowerTarget = (slug: string, targetLevel: GoalInput["targetLevel"], targetNote: string | null, conceptIds: string[]) =>
  send<{ ok: true }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/lower/apply`, { targetLevel, targetNote, conceptIds });

/** Append the additions and raise the goal's target. */
export const approveExtension = (slug: string, id: number) => send<{ extension: ExtensionView }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/extend/${id}/approve`, {});
export const discardExtension = (slug: string, id: number) =>
  fetch(`/api/goals/${encodeURIComponent(slug)}/plan/extend/${id}`, { method: "DELETE" }).then((r) => {
    if (!r.ok) throw new ApiError(`Request failed (${r.status}).`);
  });

export type PlanEvent =
  | { type: "progress"; progress: PlanProgress }
  | { type: "done"; plan: PlanView }
  | { type: "error"; message: string; problems?: string[] }
  | { type: "cancelled" };

/** A goal's roadmap build as the gateway knows it: it goes on there while the page reloads (D59). */
export interface PlanBuildStatus {
  building: boolean;
  progress: PlanProgress | null;
  /** How the last build ended, until the next one starts. Null: none is known (the app was restarted). */
  last: { state: "done" } | { state: "cancelled" } | { state: "failed"; message: string; problems?: string[] } | null;
}

async function send<T>(method: "PUT" | "POST", path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(data.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export const getProfile = () => call<{ profile: Profile | null }>("/api/profile").then((r) => r.profile);
export interface ReminderSettings {
  sessions: boolean;
  reviews: boolean;
}
export const getReminders = () => call<{ reminders: ReminderSettings }>("/api/settings/reminders").then((r) => r.reminders);
export const saveReminders = (r: Partial<ReminderSettings>) => send<{ reminders: ReminderSettings }>("PUT", "/api/settings/reminders", r).then((x) => x.reminders);
export const saveProfile = (p: Profile) => send<{ profile: Profile }>("PUT", "/api/profile", p).then((r) => r.profile);
export const listLearners = () => call<{ learners: LearnerRef[] }>("/api/learners").then((r) => r.learners);
/** Add a learner; the app then shows them. */
export const addLearner = (p: Profile) => send<{ learners: LearnerRef[] }>("POST", "/api/learners", p).then((r) => r.learners);
/** Show another learner: the goals, standing, notebooks and study times on the page become theirs. */
export const showLearner = (id: string) => send<{ learners: LearnerRef[] }>("POST", `/api/learners/${id}/show`, {}).then((r) => r.learners);
export const listGoals = () => call<{ goals: (Goal & { parentSlug?: string | null })[] }>("/api/goals").then((r) => r.goals);
/** Whether a concept is a big topic (H3); off, it's studied in ordinary sessions. */
export const setConceptSize = (conceptId: string, big: boolean) => send<GoalSummary>("POST", `/api/concepts/${encodeURIComponent(conceptId)}/size`, { big });
/** Break a concept down into its own roadmap (a sub-goal); its roadmap is planned on its page. */
export const createSubgoal = (conceptId: string, context: string | null) =>
  send<GoalSummary>("POST", `/api/concepts/${encodeURIComponent(conceptId)}/subgoal`, { context });

/** What a concept could be the same as, in the learner's other goals (D93). */
export interface SameAsCandidates {
  goal: { slug: string; statement: string };
  concepts: { id: string; title: string; status: ConceptView["status"]; estimate: number | null }[];
}
export const sameAsCandidates = (conceptId: string) => call<{ candidates: SameAsCandidates[] }>(`/api/concepts/${encodeURIComponent(conceptId)}/same-as`).then((r) => r.candidates);
/** This concept is the same as that one of another goal: it is studied there from now on, and what was done on it here goes with it. */
export const linkSameAs = (conceptId: string, otherId: string) => send<GoalSummary>("POST", `/api/concepts/${encodeURIComponent(conceptId)}/same-as`, { conceptId: otherId });
/** Study it in this goal after all. */
/** A goal that could cover a topic (D96). `fit`: what is in it looks like the same subject. */
export interface CoverCandidate {
  slug: string;
  statement: string;
  mastered: number;
  total: number;
  fit: boolean;
  /** Its concepts that share words with the topic: why it is offered. */
  matches: string[];
  /** What the tutor said of it, when asked: whether it fits the topic, and why. (`fit` then says the same.) */
  tutor?: { fit: "yes" | "partly" | "no"; why: string } | null;
}
/** What asking the tutor which goals fit a topic costs, and who would answer; null without a model. */
export const topicFitCheck = (conceptId: string) =>
  call<{ check: { estimate: Estimate | null; model: string } | null }>(`/api/concepts/${encodeURIComponent(conceptId)}/covered-by`).then((r) => r.check);
/** Ask the tutor which of your goals fit a topic: it reads their names, then the content of those that could match. */
export const checkTopicFit = (conceptId: string) => send<{ candidates: CoverCandidate[] }>("POST", `/api/concepts/${encodeURIComponent(conceptId)}/covered-by/check`, {});
/** Use a goal the learner already has for a topic, instead of a roadmap made for it. Answers with the goal the topic is in. No model is called. */
export const coverTopic = (conceptId: string, goal: string) => send<GoalSummary>("POST", `/api/concepts/${encodeURIComponent(conceptId)}/covered-by`, { goal });
/** The topic is this roadmap's own again. */
export const uncoverTopic = (conceptId: string) => sendAs<GoalSummary>("DELETE", `/api/concepts/${encodeURIComponent(conceptId)}/covered-by`, {});
export const unlinkSameAs = (conceptId: string) => sendAs<GoalSummary>("DELETE", `/api/concepts/${encodeURIComponent(conceptId)}/same-as`, {});
export const createGoal = (g: GoalInput) => send<GoalSummary>("POST", "/api/goals", g);
// A goal's course document (D97): a PDF read in the browser, kept as text page by page and as its figures. No model is called.
export interface DocumentInfo {
  title: string;
  pages: number;
  chars: number;
  figures: number;
}
/** A figure of the course document placed in a lesson's section. */
export interface LessonFigure {
  id: string;
  caption: string;
  page: number;
}
export const figureImage = (id: string) => `/api/figures/${encodeURIComponent(id)}/image`;
export const saveDocument = (slug: string, title: string, pages: string[]) => send<{ document: DocumentInfo }>("POST", `/api/goals/${encodeURIComponent(slug)}/document`, { title, pages });
export const addFigure = (slug: string, figure: { page: number; caption: string; width: number; height: number; contentType: string; data: string }) =>
  send<{ figure: { id: string } }>("POST", `/api/goals/${encodeURIComponent(slug)}/figures`, figure);
export const getGoal = (idOrSlug: string) => call<GoalSummary>(`/api/goals/${encodeURIComponent(idOrSlug)}`);
export const revealGoal = (slug: string) => send<{ ok: true }>("POST", `/api/goals/${encodeURIComponent(slug)}/reveal`, {});

export const setSource = (slug: string, kind: "syllabus" | "exam_spec", text: string) =>
  send<{ source: unknown }>("PUT", `/api/goals/${encodeURIComponent(slug)}/sources`, { kind, text });

export const approvePlan = (slug: string, planId: number) =>
  send<{ plan: PlanView }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/${planId}/approve`, {});
/** Reject a draft roadmap: it is put aside, and the goal is back to having none. No model is called. */
export const rejectPlan = (slug: string, planId: number) => send<{ ok: true }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/${planId}/reject`, {});
/** What starting the roadmap over would remove, and what building a new one would take. */
export interface RedoImpact {
  impact: { concepts: number; withProgress: number; attempts: number; cards: number; sessions: number; subgoals: string[]; /** Topics a goal of yours covers: no longer covered afterwards (those goals stay). */ covered?: string[] };
  estimate: Estimate | null;
}
export const getRedoImpact = (slug: string) => call<RedoImpact>(`/api/goals/${encodeURIComponent(slug)}/plan/redo`);
/** Start the roadmap over (destructive, any time): the goal is back to having no roadmap. */
export const redoRoadmap = (slug: string) => send<{ ok: true; removedSubgoals: number }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/redo`, { confirm: true });
/** Back to draft review: only while nothing has been studied (summary.canRebuild). */
export const reopenPlan = (slug: string) => send<{ plan: PlanView }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/reopen`, {});

export const getPlanBuild = (slug: string) => call<{ build: PlanBuildStatus }>(`/api/goals/${encodeURIComponent(slug)}/plan`).then((r) => r.build);
/** Stop a goal's roadmap build: nothing is saved. */
export const cancelPlan = (slug: string) => send<{ cancelled: boolean }>("POST", `/api/goals/${encodeURIComponent(slug)}/plan/cancel`, {});

/**
 * Build a roadmap draft, or listen to the build already running for the goal; progress, the
 * finished draft, an error or a cancel arrive through onEvent. Closing the request (`signal`, a
 * reload) only stops listening: the gateway keeps building until `cancelPlan`.
 */
export async function generatePlan(slug: string, feedback: string | null, onEvent: (e: PlanEvent) => void, signal?: AbortSignal, join = false): Promise<void> {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/plan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // `join`: only listen to a build that is running, or hear how it ended; never start one.
    body: JSON.stringify({ ...(feedback ? { feedback } : {}), ...(join ? { join: true } : {}) }),
    ...(signal ? { signal } : {}),
  });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", progress: data as PlanProgress });
    else if (name === "done") onEvent({ type: "done", plan: (data as { plan: PlanView }).plan });
    else if (name === "error") onEvent({ type: "error", ...(data as { message: string; problems?: string[] }) });
    else if (name === "cancelled") onEvent({ type: "cancelled" });
  });
}

/** `rebuild`: changing the goal, target or starting point of an unstarted roadmap reopens it as a draft. */
export const updateGoal = (slug: string, patch: Partial<Omit<GoalInput, "kind" | "sourceText">> & { rebuild?: boolean }) =>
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
  pack?: string;
  type: "numeric" | "expression" | "code" | "quantity" | "choice" | "equation" | "short" | "chronology" | "essay" | "revise" | "identify" | "analysis" | "task";
  prompt: string;
  hints: string[];
  difficulty: number;
  variables?: string[];
  starter?: string;
  options?: string[];
  reactants?: string[];
  products?: string[];
  /** Chronology: events in the order shown (shuffled). */
  events?: string[];
  /** Skill task: paste the work itself, or report what you did and how it went. */
  submit?: "work" | "report";
  /** Original work for the Researcher rung: a longer submission. */
  original?: boolean;
  /** Visual art: the artwork's image (served by the gateway) and its credit line. */
  image?: string;
  credit?: string;
  medium?: string | null;
  /** Analysis: shown with the question. Identify: revealed after an attempt. */
  artwork?: ArtworkLabel | null;
  /** Writing: the brief's word range, or the passage to revise. */
  minWords?: number;
  maxWords?: number;
  passage?: string;
  /** Revealed after an attempt. */
  correctIndex?: number;
  coefficients?: number[] | null;
  rubric?: string[];
  /** Chronology, revealed after an attempt: the events in order with their years. */
  timeline?: { text: string; year: string }[];
  attempts: {
    kind: "answer" | "reveal";
    response: string | null;
    /** The steps written above the answer (PW1). */
    working?: string | null;
    correct: boolean;
    score: number;
    feedback: string | null;
    model: string | null;
    ts: string;
    /** A second opinion; its score is already the attempt's score. */
    appeal: { reason: string | null; originalScore: number; feedback: string; model: string | null; ts: string } | null;
  }[];
  /** Model-graded: you can ask for a second opinion. */
  appealable?: boolean;
  /** Part of an open assessment: one answer, no hints or solutions, no grade until it's finished. */
  exam?: boolean;
  firstScore: number | null;
  solution?: string;
  answer?: string;
}

export interface ArtworkLabel {
  title: string;
  artist: string | null;
  dateText: string | null;
  medium: string | null;
  credit: string;
  pageUrl: string | null;
}

export interface UploadedArtwork extends ArtworkLabel {
  id: string;
  image: string;
}

/** A work a tutor named (D89), as a source has it: its image (served by the gateway) and where it is from. Null: no source has it. */
export interface FoundArtwork {
  id: string;
  source: "aic" | "met" | "commons" | "upload";
  title: string;
  artist: string | null;
  dateText: string | null;
  credit: string;
  pageUrl: string | null;
  image: string;
}
export const findArtwork = (artist: string | null, title: string) =>
  send<{ artwork: FoundArtwork | null }>("POST", "/api/art/find", { title, artist }).then((r) => r.artwork);
export const listArt = (slug: string) => call<{ artworks: UploadedArtwork[] }>(`/api/goals/${encodeURIComponent(slug)}/art`).then((r) => r.artworks);

/** Add your own image (a lecture slide, a photo from a museum visit) with what you know about it. */
export async function uploadArt(slug: string, file: File, meta: { title: string; artist?: string; year?: number | null; medium?: string }) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new ApiError("Couldn't read that file."));
    reader.readAsDataURL(file);
  });
  return send<{ artwork: UploadedArtwork }>("POST", `/api/goals/${encodeURIComponent(slug)}/art`, { contentType: file.type, data, ...meta }).then((r) => r.artwork);
}

export interface PracticeState {
  goal: { slug: string; statement: string; mode: string };
  /** The age band of the goal's grade (PW1: the youngest get no formula box). */
  band?: Band | null;
  concept: ConceptView & { masteryCriteria: string; pack: string };
  supported: boolean;
  items: PracticeItem[];
  /** Recent graded scores for the concept, oldest first: a skill's rubric trend. */
  trend?: { score: number; kind: string; ts: string }[];
  /** What "5 more problems" would take with the drill model; null when it couldn't be worked out quickly. */
  estimate?: Estimate | null;
}

export type PracticeProgress =
  | { stage: "generating"; round: number }
  | { stage: "verifying"; checked: number; total: number }
  | { stage: "rejected"; reason: string };

export interface AttemptResult {
  correct: boolean;
  score: number;
  grader?: "deterministic" | "llm";
  feedback: string;
  failures?: { test: string; error: string }[];
  model?: string;
  counted: boolean;
  item: PracticeItem;
}

export interface AppealResult {
  correct: boolean;
  score: number;
  feedback: string;
  model?: string;
  originalScore: number;
  /** False when only one model is connected, so the same model graded it again from scratch. */
  differentModel: boolean;
  item: PracticeItem;
}

export const getPractice = (conceptId: string) => call<PracticeState>(`/api/concepts/${encodeURIComponent(conceptId)}/practice`);
/** `working`: the steps above the answer in math and science (PW1), kept with it; only `response` is checked. */
/** `worked`: the response is the steps and the answer in one box, graded by a model as a check-in problem is (PW2). */
export const attempt = (itemId: string, response: string, working?: string, worked = false) =>
  send<AttemptResult>("POST", `/api/items/${encodeURIComponent(itemId)}/attempt`, { response, ...(working?.trim() ? { working } : {}), ...(worked ? { worked: true } : {}) });
export const reveal = (itemId: string) => send<AttemptResult>("POST", `/api/items/${encodeURIComponent(itemId)}/reveal`, {});
/** "This grade looks wrong": another model grades the latest answer again. */
export const appeal = (itemId: string, reason: string | null) => send<AppealResult>("POST", `/api/items/${encodeURIComponent(itemId)}/appeal`, { reason });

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

// ---------- worksheets (D103) ----------

/** A worksheet in a goal's list: how far it is done, by first answers. */
export interface WorksheetSummary {
  id: string;
  code: string;
  title: string;
  createdAt: string;
  problems: number;
  answered: number;
  right: number;
}
/** A worksheet: a fixed, ordered set of practice problems of one goal. */
export interface Worksheet {
  id: string;
  /** Short, to find it again (printed on the sheet later). */
  code: string;
  title: string;
  createdAt: string;
  goal: { slug: string; statement: string };
  band: Band | null;
  /** How many problems were asked for, when the checker let fewer through. */
  asked?: number;
  concepts: { id: string; title: string }[];
  items: (PracticeItem & { concept: string })[];
  result: { problems: number; answered: number; right: number };
}
export type WorksheetProgress = (PracticeProgress | { stage: "concept"; done: number; total: number }) & { concept?: string };
export const listWorksheets = (slug: string) => call<{ worksheets: WorksheetSummary[] }>(`/api/goals/${encodeURIComponent(slug)}/worksheets`).then((r) => r.worksheets);
export const getWorksheet = (id: string) => call<{ worksheet: Worksheet }>(`/api/worksheets/${encodeURIComponent(id)}`).then((r) => r.worksheet);
export const deleteWorksheet = (id: string) => sendAs<{ ok: true }>("DELETE", `/api/worksheets/${encodeURIComponent(id)}`, {});
/** The worksheet as a PDF (WS2): typeset, saved in the goal's folder, and that folder shown. No model is called. */
export const saveWorksheetPdf = (id: string) => send<{ file: string; folder: string; shown: boolean; /** Its formulas are shown as typed: the sheet couldn't be typeset with them drawn. */ plainMath: boolean }>("POST", `/api/worksheets/${encodeURIComponent(id)}/pdf`, {});
/** A mark made by hand on a paper worksheet. */
export type PaperMark = "right" | "partly" | "wrong";
/** Results from paper (WS3): each mark becomes that problem's first answer. Problems answered already are skipped. No model is called. */
export const saveWorksheetMarks = (id: string, marks: { itemId: string; mark: PaperMark }[]) =>
  send<{ worksheet: Worksheet; recorded: number; skipped: number }>("POST", `/api/worksheets/${encodeURIComponent(id)}/marks`, { marks });
/** What making a worksheet over this many concepts would take. */
export const worksheetEstimate = (slug: string, concepts: number, count: number) =>
  call<{ estimate: Estimate | null }>(`/api/goals/${encodeURIComponent(slug)}/worksheets/estimate?concepts=${concepts}&count=${count}`).then((r) => r.estimate);
export async function makeWorksheet(
  slug: string,
  body: { conceptIds: string[]; count: number; title: string | null; wording?: string | null },
  onEvent: (e: { type: "progress"; progress: WorksheetProgress } | { type: "done"; worksheet: Worksheet; asked: number; rejected: number } | { type: "error"; message: string }) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/worksheets`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message ?? `Couldn't make the worksheet (${res.status}).`);
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", progress: data as WorksheetProgress });
    else if (name === "done") onEvent({ type: "done", ...(data as { worksheet: Worksheet; asked: number; rejected: number }) });
    else if (name === "error") onEvent({ type: "error", message: (data as { message: string }).message });
  });
}

// ---------- study sessions (M5) ----------

export interface WorkedExample {
  problem: string;
  steps: string;
  answer?: string | null;
  /** Programming: the example program, which ran and passed its tests if `verified`. */
  code?: string | null;
  verified: boolean;
}

export interface Lesson {
  title: string;
  intro: string;
  /** Written for a grade (D100): how it reads, measured by the app. */
  reading?: { grade: number | null; sentenceWords: number; for: SchoolGrade; rewritten: boolean };
  /** Something to try before the explanation (D101): the steps of one short activity. */
  explore?: string[];
  sections: { heading: string; body: string; /** The one rule the section teaches, shown in a box of its own. */ rule?: string | null; /** A margin note: a hint or a side fact. */ note?: string | null; /** Works of art the section is about (D89): looked up and shown under it. Absent in older lessons. */ artworks?: { artist: string | null; title: string; caption?: string }[]; /** Figures of the learner's course document that the section is written around (D97). */ figures?: LessonFigure[] }[];
  workedExamples: WorkedExample[];
  keyIdeas: string[];
  /** The concept was too broad for one session: what this lesson left out (H3). */
  tooBig?: string | null;
  commonMistakes: string[];
  cards: { front: string; back: string }[];
  /** A check question; "problem": worked out by hand (math and the sciences). Its rubric and answer come once it is answered. */
  checkQuestions: { question: string; kind?: "problem" | "explain" | "choice"; rubric?: string[]; answer?: string | null; /** Multiple choice: the options, and the key once answered. */ options?: string[]; correctIndex?: number }[];
}

export interface CheckResult {
  index: number;
  answer: string;
  score: number;
  feedback: string;
  misconception: string | null;
  model?: string | null;
  /** Answered again after seeing the rubric (for a lesson's own question, the latest answer is the one that counts). */
  resubmitted?: boolean;
  /** A second opinion; it already replaced score and feedback. */
  appeal?: { reason: string | null; originalScore: number; originalFeedback: string; model: string | null } | null;
}

/** "This grade looks wrong" on an explanation: another model grades it again (once). */
export const appealCheck = (sessionId: string, index: number, reason: string | null) =>
  send<{ result: CheckResult; differentModel: boolean }>("POST", `/api/sessions/${sessionId}/check-appeal`, { index, reason });

export type SessionStep = "warmup" | "learn" | "check" | "practice" | "wrapup";

/** An age band (D100): what the page is laid out for. */
export type Band = "k2" | "35" | "68" | "912";

export interface SessionView {
  id: string;
  /** The band of the goal's grade; null or absent: no grade. */
  band?: Band | null;
  status: "preparing" | "ready" | "active" | "done" | "discarded" | "failed";
  fresh: boolean;
  error: string | null;
  /** Where the learner stands on this lesson's concept: lessons finished on it before this one, and their work on it so far (0–1). */
  prior?: { lessons: number; estimate: number | null } | null;
  blueprint: {
    focus: { conceptId: string; title: string; pack: string; masteryCriteria: string } | null;
    /** The learner chose this concept ("Study") instead of the roadmap's next one. */
    chosen?: boolean;
    /** What the learner asked this session to focus on (H1). */
    context?: string;
    remediation: string[];
    minutes: number;
    plan: { reviewsMin: number; learnMin: number; checkMin: number; practiceMin: number };
    practiceCount: number;
    nextSlot: { start: string; minutes: number } | null;
    /** A refresher for something learned before (maintenance goals, or everything mastered). */
    refresh?: boolean;
  };
  lesson: Lesson | null;
  items: PracticeItem[];
  /** Interleaved problems from an earlier concept. */
  reviewItems?: PracticeItem[];
  reviewConcept?: { id: string; title: string } | null;
  /** Your own sources for this concept, and the reading this session assigned (N1). */
  sources?: SessionSource[];
  reading?: SessionSource | null;
  /** Problems you reported in the lesson, and what the tutor made of each (L2). */
  reports?: LessonReport[];
  /** Teach-back: who to explain to, the rubric and your attempts. Null when the session has no lesson. */
  teach?: TeachState | null;
  /** `reached`: the furthest step so far; every step up to it can be revisited. */
  progress: { step: SessionStep | null; reached?: SessionStep | null; checks: CheckResult[]; reviews: number };
  messages: { role: "user" | "assistant"; text: string; ts: string }[];
  summary: SessionSummary | null;
  preparedAt: string | null;
  startedAt: string | null;
}

export interface SessionSummary {
  concept: string | null;
  /** Interleaved problems from an earlier concept. */
  review?: { concept: string | null; answered: number; correct: number; total: number } | null;
  practice: { answered: number; correct: number; total: number };
  check: number | null;
  reviews: number;
  newMisconceptions: string[];
  cardsAdded: number;
  reflection: string | null;
  minutes: number | null;
  /** Where the lesson's concept stands after it (0–1), and whether that masters it. Absent on lessons finished before this was recorded. */
  standing?: { estimate: number | null; mastered: boolean } | null;
}

export interface DueCard {
  id: string;
  conceptId: string;
  front: string;
  back: string;
  due: string;
}

export interface SessionState {
  session: SessionView | null;
  preparing: boolean;
  /** Lessons set aside when another was opened (PK1): gone back to from their concept's row. */
  parked: { conceptId: string; status: "ready" | "active" }[];
  dueCards: DueCard[];
  hasRoadmap: boolean;
}

export type PrepareProgress = { stage: "planning" } | { stage: "lesson" } | { stage: "practice"; detail?: string } | { stage: "ready" };

export const getSession = (slug: string) => call<SessionState>(`/api/goals/${encodeURIComponent(slug)}/session`);
/** A lesson finished on a goal (LS1). */
export interface FinishedLesson {
  id: string;
  conceptId: string;
  title: string;
  endedAt: string | null;
}
/** A finished lesson, to read again as it was taken (LS1). */
export interface PastLessonView {
  session: SessionView;
  goal: { slug: string; statement: string };
  endedAt: string | null;
}
export const getFinishedLessons = (slug: string) => call<{ lessons: FinishedLesson[] }>(`/api/goals/${encodeURIComponent(slug)}/lessons`);
export const getPastLesson = (id: string) => call<PastLessonView>(`/api/sessions/${encodeURIComponent(id)}`);
/** A problem reported in a lesson: the tutor's verdict, its answer, and what it changed. */
export interface LessonReport {
  ts: string;
  quote: string;
  problem: string;
  verdict: "right" | "wrong";
  reason: string;
  edits: { label: string; before: string; after: string }[];
  /** Changes the tutor asked for that couldn't be placed. */
  missed?: number;
  model: string | null;
}
/** Report a problem in the lesson. The tutor judges it and corrects the lesson only if the report is right. */
export const reportLessonProblem = (sessionId: string, quote: string, problem: string) => send<{ report: LessonReport; session: SessionView }>("POST", `/api/sessions/${sessionId}/report`, { quote, problem });
/** An answer typed on the phone for one of a lesson's questions: a draft until it is submitted on the computer. */
export interface PhoneDraft {
  key: string;
  text: string;
  at: string;
}
/** A link for answering a lesson from a phone: its QR code as rows of dark and light squares. */
export interface PhoneLink {
  url: string;
  qr: boolean[][];
  expiresAt: string;
}
/**
 * Where a phone link's routes are (PH7): `target` is the page's own address, a lesson's (`/api/sessions/<id>`), a
 * concept's practice page (`/api/concepts/<id>/practice`) or a worksheet's (`/api/worksheets/<id>`).
 */
const phonePath = (target: string) => `${target}/phone`;
export const openPhoneLink = (target: string) => send<PhoneLink>("POST", phonePath(target), {});
/** A photo of handwritten work the phone sent for a question: kept on the computer only until it is read and confirmed. */
export interface PhonePhoto {
  key: string;
  at: string;
  bytes: number;
}
export const phoneStatus = (target: string) =>
  call<{ open: true; connected: boolean; expiresAt: string; drafts: PhoneDraft[]; photos?: PhonePhoto[]; /** Answers the phone had graded (PH4). */ graded?: number; /** What a photo can be used for here (PH9): read by the tutor's model, graded by the grader's. */ sees?: PhoneSees } | { open: false }>(phonePath(target));
/** Whether the tutor's models can read a photo into text, and the grader's grade one as it is (PH9): only models that can see pictures. */
export interface PhoneSees {
  read: boolean;
  grade: boolean;
}
/** Grade a question's photo as it is (PH9): the grader's model reads it and grades it in one call. */
export const submitPhonePhoto = (target: string, key: string) =>
  send<{ result: { score: number; correct: boolean | null; feedback: string | null }; status: Awaited<ReturnType<typeof discardPhonePhoto>> }>("POST", `${phonePath(target)}/submit/${encodeURIComponent(key)}`, {});
/** Where the computer shows a question's photo from (this computer only). */
export const phonePhotoUrl = (target: string, key: string, at: string) => `${phonePath(target)}/photo/${encodeURIComponent(key)}?at=${encodeURIComponent(at)}`;
/** Have the photo read: what is written in it, as text and formulas, copied and not corrected. One model call. */
export const readPhonePhoto = (target: string, key: string) => send<{ text: string; /** Which photo was read. */ at: string | null }>("POST", `${phonePath(target)}/read/${encodeURIComponent(key)}`, {});
/** Forget the photo the learner was shown (`at`); the reply is what the phone has sent, as it is now. */
export const discardPhonePhoto = (target: string, key: string, at: string) =>
  sendAs<{ open: true; connected: boolean; expiresAt: string; drafts: PhoneDraft[]; photos?: PhonePhoto[] } | { open: false }>("DELETE", `${phonePath(target)}/photo/${encodeURIComponent(key)}`, { at });
export const closePhoneLink = (target: string) => sendAs<{ open: false }>("DELETE", phonePath(target), {});
export const startSession = (id: string) => send<{ session: SessionView }>("POST", `/api/sessions/${id}/start`, {});
export const setStep = (id: string, step: SessionStep) => send<{ ok: true }>("POST", `/api/sessions/${id}/step`, { step });
/** More check questions while checking: written and (in math) proved, then added after the lesson's own. One model call. */
export const moreChecks = (id: string, count = 2) => send<{ session: SessionView; added: number }>("POST", `/api/sessions/${id}/more-checks`, { count });
export const checkAnswer = (id: string, index: number, answer: string) =>
  send<{ result: CheckResult; counted: boolean; rubric: string[]; /** A problem's final answer, once answered. */ answer?: string | null; /** A multiple-choice question's key. */ correctIndex?: number }>("POST", `/api/sessions/${id}/check`, { index, answer });
export const completeSession = (id: string, reflection: string | null) => send<{ summary: SessionSummary; usage: UsageTotals }>("POST", `/api/sessions/${id}/complete`, { reflection });
export const reviewCard = (slug: string, cardId: string, rating: 1 | 2 | 3 | 4) =>
  send<{ due: string; dueCards: DueCard[] }>("POST", `/api/goals/${encodeURIComponent(slug)}/reviews`, { cardId, rating });

export type PrepareEvent =
  | { type: "progress"; progress: PrepareProgress }
  | { type: "done"; session: SessionView }
  | { type: "cancelled" }
  | { type: "error"; message: string };

/**
 * Prepare (or with `regenerate`, replace) the goal's session; progress arrives over SSE. With
 * `conceptId`, the session is about that concept (the learner chose to study it).
 */
export async function prepareSession(
  slug: string,
  onEvent: (e: PrepareEvent) => void,
  signal?: AbortSignal,
  regenerate = false,
  conceptId: string | null = null,
  /** What the learner wants this session to focus on, in their words (H1). */
  context: string | null = null,
) {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/session/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(regenerate ? { regenerate: true } : {}), ...(conceptId ? { conceptId } : {}), ...(context ? { context } : {}) }),
    ...(signal ? { signal } : {}),
  });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", progress: data as PrepareProgress });
    else if (name === "done") onEvent({ type: "done", session: (data as { session: SessionView }).session });
    else if (name === "cancelled") onEvent({ type: "cancelled" });
    else if (name === "error") onEvent({ type: "error", message: (data as { message: string }).message });
  });
}

/** Throw away the lesson set aside on a concept (PK2): the one under way first. */
export const removeParkedLesson = (slug: string, conceptId: string) => send<{ removed: number }>("POST", `/api/goals/${encodeURIComponent(slug)}/session/parked/remove`, { conceptId });
/** Stop an in-flight preparation (its model calls are aborted on the gateway). */
export const cancelPreparation = (slug: string) => send<{ cancelled: boolean }>("POST", `/api/goals/${encodeURIComponent(slug)}/session/cancel`, {});

/** Ask the tutor beside practice, outside a lesson (PT2): streamed; the conversation is the page's. `signal` stops it (the page was left). */
export async function askPracticeTutor(
  slug: string,
  body: { question: string; quote: string | null; problem: boolean; conceptId: string | null; history: { role: "user" | "assistant"; text: string }[] },
  onDelta: (t: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/practice/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({ question: body.question, ...(body.quote ? { quote: body.quote, ...(body.problem ? { about: "problem" } : {}) } : {}), ...(body.conceptId ? { conceptId: body.conceptId } : {}), history: body.history }),
  });
  if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { message?: string }).message ?? `The tutor couldn't answer (${res.status}).`);
  let error: string | null = null;
  await readEvents(res, (name, data) => {
    if (name === "delta") onDelta((data as { text: string }).text);
    else if (name === "error") error = (data as { message: string }).message;
  });
  if (error) throw new ApiError(error);
}

/** `graded`: the question is about graded work; the reply is checked before it's shown (DESIGN §11). */
export async function askTutor(
  sessionId: string,
  question: string,
  onDelta: (t: string) => void,
  signal?: AbortSignal,
  graded = false,
  onChecking?: () => void,
  /** A passage highlighted in the session that the question is about. */
  quote: string | null = null,
  /** The quote is a problem being worked on, not a passage: the tutor hints, and doesn't answer it. */
  problem = false,
): Promise<void> {
  const res = await fetch(`/api/sessions/${sessionId}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question, ...(quote ? { quote, ...(problem ? { about: "problem" } : {}) } : {}), ...(graded ? { graded: true } : {}) }),
    ...(signal ? { signal } : {}),
  });
  let error: string | null = null;
  await readEvents(res, (name, data) => {
    if (name === "checking") onChecking?.();
    else if (name === "delta") onDelta((data as { text: string }).text);
    else if (name === "error") error = (data as { message: string }).message;
  });
  if (error) throw new ApiError(error);
}

// ---------- usage & cost (DESIGN §13) ----------

export interface UsageTotals {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  costUsd: number;
  /** Hosted calls with no known price: not in costUsd. */
  unpricedCalls: number;
}

export interface UsageGroup extends UsageTotals {
  key: string;
  label: string;
}

export interface ModelCall {
  ts: string;
  purpose: string | null;
  role: string | null;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  durationMs: number;
  status: "ok" | "error" | "cancelled";
  fallback: boolean;
  background: boolean;
  goalId: string | null;
  costUsd: number | null;
}

export type UsageRange = "week" | "month" | "30d" | "all";

export interface UsageReport {
  range: UsageRange;
  timeZone: string;
  totals: UsageTotals;
  byDay: UsageGroup[];
  byRole: UsageGroup[];
  byPurpose: UsageGroup[];
  /** By feature (standing, connections, library…); the empty key is core learning. */
  byFeature: UsageGroup[];
  byModel: UsageGroup[];
  byGoal: UsageGroup[];
  byLearner: UsageGroup[];
  recent: ModelCall[];
}

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  source: "builtin" | "openrouter" | "custom" | "local";
  asOf: string | null;
}

export interface ModelPrice {
  ref: string;
  inUse: boolean;
  price: Price | null;
}

export const getUsage = (range: UsageRange) => call<UsageReport>(`/api/usage?range=${range}`);
export const getGoalUsage = (slug: string) => call<{ totals: UsageTotals }>(`/api/goals/${encodeURIComponent(slug)}/usage`).then((r) => r.totals);
export const getPrices = () => call<{ builtinAsOf: string; models: ModelPrice[] }>("/api/usage/prices");
export const setPrice = (ref: string, price: { input: number; output: number } | null) => send<{ ok: true }>("PUT", "/api/usage/prices", { ref, price });

export interface Estimate {
  tokens: [number, number];
  /** null when a model in the estimate has no known price. */
  costUsd: [number, number] | null;
  unpriced: string[];
  calibrated: boolean;
  models: Partial<Record<Role, string>>;
}

export interface GoalEstimate {
  plan: Estimate;
  session: Estimate;
  /** Finishing the current roadmap (draft or approved); null without one. */
  roadmap: (Estimate & { sessions: [number, number]; hours: number; planStatus: "draft" | "approved" }) | null;
  spent: UsageTotals;
}

export interface BudgetStatus {
  budgetUsd: number | null;
  spentUsd: number;
  unpricedCalls: number;
  fraction: number | null;
  state: "none" | "ok" | "warning" | "reached";
  monthStart: string;
  prepareAhead: boolean;
  backgroundAllowed: boolean;
}

/** What each kind of action (tutor reply, grading, second opinion, …) costs with the configured models. */
export const getActionEstimates = () =>
  call<{ actions: import("./CostEstimate.tsx").ActionEstimates | null }>("/api/usage/actions").then((r) => r.actions);
export const getEstimate = (slug: string) => call<GoalEstimate>(`/api/goals/${encodeURIComponent(slug)}/estimate`);
export const previewEstimate = (roles: Partial<Record<Role, string | null>>) => call<{ plan: Estimate; session: Estimate }>("/api/usage/estimate", { roles });
export const getBudget = () => call<BudgetStatus>("/api/usage/budget");
export const saveUsageSettings = (s: { monthlyBudgetUsd?: number | null; prepareAhead?: boolean }) => send<BudgetStatus>("PUT", "/api/usage/settings", s);

/** "$0.03–0.09", "$4–7", or one figure when both ends round the same. */
export function formatUsdRange([lo, hi]: [number, number]): string {
  const a = formatUsd(lo);
  const b = formatUsd(hi);
  if (a === b) return a;
  return `${a}–${b.replace("$", "")}`;
}

/** "$0.04", "$0.004", "$12.30". Exact zero (local models) shows as "$0"; cheap models cost fractions of a cent. */
export function formatUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.0001) return "<$0.0001";
  if (n < 0.01) return `$${Number(n.toPrecision(1))}`;
  return `$${n < 100 ? n.toFixed(2) : n.toFixed(0)}`;
}

/** "850", "12.4k", "2.4M" tokens. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

// ---------- assessments (M6) ----------

export interface AssessmentView {
  id: string;
  goalId: string;
  /** The age band of the goal's grade (PW1: the youngest get no formula box). */
  band?: Band | null;
  kind: "diagnostic" | "checkpoint";
  milestoneId: string | null;
  milestoneTitle: string | null;
  checkpoint: string | null;
  status: "preparing" | "open" | "done" | "abandoned";
  score: number | null;
  result: { concepts: { conceptId: string; title: string; score: number; answered: number; total: number }[]; placed: string[]; passed: boolean } | null;
  createdAt: string;
  finishedAt: string | null;
  items: PracticeItem[];
}

export const listAssessments = (slug: string) =>
  call<{
    assessments: Omit<AssessmentView, "items" | "milestoneTitle" | "checkpoint">[];
    checkpointReady: Record<string, boolean>;
    pledgeRequired: boolean;
    /** What writing the starting-point check and each milestone's checkpoint would take. */
    estimates?: { diagnostic: Estimate; checkpoints: Record<string, Estimate> } | null;
  }>(`/api/goals/${encodeURIComponent(slug)}/assessments`);
export const getAssessment = (id: string) => call<{ assessment: AssessmentView }>(`/api/assessments/${id}`).then((r) => r.assessment);
export const finishAssessment = (id: string) => send<{ assessment: AssessmentView }>("POST", `/api/assessments/${id}/finish`, {}).then((r) => r.assessment);
export const abandonAssessment = (id: string) => send<{ assessment: AssessmentView }>("POST", `/api/assessments/${id}/abandon`, {}).then((r) => r.assessment);

/** Write the questions for a starting-point check or a checkpoint; progress arrives over SSE. */
export async function createAssessment(
  slug: string,
  body: { kind: "diagnostic" | "checkpoint"; milestoneId?: string; pledge?: boolean },
  onEvent: (e: { type: "progress"; concept: string; done: number; total: number } | { type: "done"; assessment: AssessmentView } | { type: "error"; message: string } | { type: "cancelled" }) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/goals/${encodeURIComponent(slug)}/assessments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", ...(data as { concept: string; done: number; total: number }) });
    else if (name === "done") onEvent({ type: "done", assessment: (data as { assessment: AssessmentView }).assessment });
    else if (name === "cancelled") onEvent({ type: "cancelled" });
    else if (name === "error") onEvent({ type: "error", message: (data as { message: string }).message });
  });
}

// ---------- standing (K1) ----------

export interface StandingEntry {
  id: number;
  text: string;
  concepts: { id: string; title: string; goalSlug: string; mastered: boolean; coverage: "full" | "part" }[];
  /** Computed by the gateway from coverage and mastery. */
  mastered: boolean;
}
export interface StandingRung {
  rung: number;
  name: string;
  capability: string;
  entries: StandingEntry[];
  masteredCount: number;
  met: boolean;
}
export interface StandingOf {
  provisional: number;
  held: number;
  examined: number | null;
  rusty: boolean;
  next: { rung: number; name: string; entriesLeft: number } | null;
}
export interface StandingText {
  field: string;
  headline: string;
  summary: string;
  rusty: string | null;
  details: string[];
}
export interface StandingSubfield {
  id: string;
  name: string;
  ladder: { id: string; name: string };
  conceptCount: number;
  rungs: StandingRung[] | null;
  standing: StandingOf | null;
}
export interface FeatureUsage {
  total: UsageTotals;
  byFeature: Record<string, UsageTotals>;
}
export interface StandingDiversity {
  kinds: { kind: string; label: string; count: number }[];
  /** Studied from one kind only. */
  single: boolean;
}
export interface StandingGap {
  rung: number;
  rungName: string;
  entries: { text: string; rungName: string; inGoals: boolean }[];
  needed: number;
}
export type ExamReady = { rung: number; name: string; originalWork: boolean } | { rung: null; reason: string };
export interface StandingExamView {
  id: string;
  subfieldId: string;
  kind: "exam" | "original_work";
  rung: number;
  rungName: string;
  subfieldName: string;
  status: "preparing" | "open" | "grading" | "done" | "abandoned";
  minutes: number;
  openedAt: string | null;
  deadline: string | null;
  result: { concepts: { conceptId: string; title: string; score: number; answered: boolean }[]; passed: boolean; late: number; secondOpinions: number } | null;
  score: number | null;
  createdAt: string;
  finishedAt: string | null;
  items: PracticeItem[];
}
export interface StandingState {
  fields: { field: string; subfields: StandingSubfield[] }[];
  text: StandingText[];
  /** Tokens and cost of the standing features so far. */
  usage: FeatureUsage;
  /** What the next actions would cost; null without a model. */
  estimates: { exam: Record<string, Estimate>; sorting: Estimate | null } | null;
  /** Per subfield: what separates you from the next rung (absent at the top of a ladder). */
  gaps: Record<string, StandingGap>;
  /** Per subfield: the kinds of source you've studied it from (absent until you've studied something). */
  diversity: Record<string, StandingDiversity>;
  exams: {
    ready: Record<string, ExamReady>;
    latest: Record<string, Omit<StandingExamView, "items">>;
    calibration: { examined: number; passed: number };
  };
  pending: { untagged: number; noSyllabus: number; unmapped: number };
  prepare: { running: boolean; error: string | null; finishedAt: string | null };
}
export const getStanding = () => call<StandingState>("/api/standing");
export const prepareStanding = () => call<StandingState>("/api/standing/prepare", {});

export const getStandingExam = (id: string) => call<{ exam: StandingExamView }>(`/api/standing/exams/${id}`).then((r) => r.exam);
export const finishStandingExam = (id: string) => send<{ exam: StandingExamView }>("POST", `/api/standing/exams/${id}/finish`, {}).then((r) => r.exam);
export const abandonStandingExam = (id: string) => send<{ exam: StandingExamView }>("POST", `/api/standing/exams/${id}/abandon`, {}).then((r) => r.exam);

/** Write a standing exam's questions; progress arrives over SSE. Always pledged (closed-book). */
export async function createStandingExam(
  subfieldId: string,
  onEvent: (e: { type: "progress"; concept: string; done: number; total: number } | { type: "done"; exam: StandingExamView } | { type: "error"; message: string } | { type: "cancelled" }) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/standing/exams", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subfieldId, pledge: true }), ...(signal ? { signal } : {}) });
  await readEvents(res, (name, data) => {
    if (name === "progress") onEvent({ type: "progress", ...(data as { concept: string; done: number; total: number }) });
    else if (name === "done") onEvent({ type: "done", exam: (data as { exam: StandingExamView }).exam });
    else if (name === "cancelled") onEvent({ type: "cancelled" });
    else if (name === "error") onEvent({ type: "error", message: (data as { message: string }).message });
  });
}

// ---------- the tutors' transcript (K4) ----------

export interface TranscriptFact {
  id: number;
  /** null: a general note about you, known to every field's tutor. */
  field: string | null;
  kind: "mistake" | "works" | "prefers" | "note";
  text: string;
  sessionId: string | null;
  goalSlug: string | null;
  goalStatement: string | null;
  createdAt: string;
}
export const getTranscript = () => call<{ facts: TranscriptFact[] }>("/api/transcript").then((r) => r.facts);
export const deleteTranscriptFact = (id: number) => send<{ facts: TranscriptFact[] }>("POST", `/api/transcript/${id}/delete`, {}).then((r) => r.facts);

/** A goal for the next rung in a subfield, made from the gap (K5). You review its roadmap as usual. */
export const createNextRungGoal = (subfieldId: string) => send<{ goal: Goal }>("POST", "/api/standing/next-goal", { subfieldId }).then((r) => r.goal);

// ---------- the library (N1) ----------

export type SourceKind = "text" | "paper" | "video" | "site" | "person" | "tool";
export interface SourceLink {
  conceptId: string;
  locator: string | null;
  /** Sessions on this concept assign this reading instead of a model-written lesson. */
  assign: boolean;
}
export interface LibrarySource {
  id: number;
  kind: SourceKind;
  title: string;
  url: string | null;
  note: string | null;
  excerpt: string | null;
  /** "suggested": proposed by the tutor; not used until you confirm it. */
  status: "active" | "suggested";
  createdAt: string;
  concepts: SourceLink[];
  /** Your assessment of it (N4), once made. */
  assessment: { response: string; score: number; feedback: string; answeredAt: string; originalScore: number | null; appealable: boolean } | null;
  /** Assigned as a reading but not assessed yet. */
  needsVetting: boolean;
  /** The question that vets this source. */
  vettingQuestion: string;
  /** Its saved copy to read in the app (RD1), if it has one. */
  snapshot?: Pick<Snapshot, "site" | "retrievedAt" | "words" | "via"> | null;
}
export type SourceInput = Pick<LibrarySource, "kind" | "title" | "url" | "note" | "excerpt"> & { concepts: { conceptId: string; locator?: string | null; assign?: boolean }[] };
/** A source as a session shows it. */
export interface SessionSource {
  id: number;
  kind: SourceKind;
  title: string;
  url: string | null;
  locator: string | null;
  note: string | null;
}
const lib = (r: { sources: LibrarySource[] }) => r.sources;
export const getLibrary = (slug: string) => call<{ sources: LibrarySource[]; vettingRubric: string[]; usage: FeatureUsage; estimates: { suggest: Estimate; vet: Estimate } | null }>(`/api/goals/${encodeURIComponent(slug)}/library`);
export const assessSource = (id: number, response: string) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${id}/assess`, { response }).then(lib);
export const appealSourceAssessment = (id: number) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${id}/assess/appeal`, {}).then(lib);
export const addSource = (slug: string, s: SourceInput) => send<{ sources: LibrarySource[] }>("POST", `/api/goals/${encodeURIComponent(slug)}/library`, s).then(lib);
export const updateSource = (id: number, s: SourceInput) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${id}`, s).then(lib);
export const confirmSource = (id: number) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${id}/confirm`, {}).then(lib);
export const deleteSource = (id: number) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${id}/delete`, {}).then(lib);
export const suggestSources = (slug: string) => send<{ sources: LibrarySource[]; suggested: number }>("POST", `/api/goals/${encodeURIComponent(slug)}/library/suggest`, {});

// ---------- connection questions (N2) ----------

export interface ConnectionConcept {
  id: string;
  title: string;
  field: string;
  subfield: string;
  goalSlug: string;
}
export interface LinkQuestion {
  id: number;
  a: ConnectionConcept;
  b: ConnectionConcept;
  status: "open" | "answered";
  question: string;
  rubric: string[];
  /** A model answer; shown once you've answered. */
  reference: string | null;
  response: string | null;
  score: number | null;
  feedback: string | null;
  /** 80% or more: the link is proven. */
  proven: boolean;
  originalScore: number | null;
  appealable: boolean;
  answeredAt: string | null;
}
export interface ConnectionsState {
  open: LinkQuestion | null;
  answered: LinkQuestion[];
  /** How many pairs of your mastered concepts could be asked about now. */
  available: number;
  /** What the next question would cost (only on the list). */
  estimate?: Estimate | null;
  /** What connection questions have cost so far (only on the list). */
  usage?: UsageTotals;
}
export const getConnections = () => call<ConnectionsState>("/api/connections");
export const nextConnection = () => send<ConnectionsState>("POST", "/api/connections", {});
export const answerConnection = (id: number, response: string) => send<ConnectionsState>("POST", `/api/connections/${id}/answer`, { response });
export const appealConnection = (id: number) => send<ConnectionsState>("POST", `/api/connections/${id}/appeal`, {});
export const skipConnection = (id: number) => send<ConnectionsState>("POST", `/api/connections/${id}/skip`, {});

// ---------- the map (N5) ----------

export interface LearningMap {
  sources: { id: number; title: string; kind: string; goalSlug: string; goalStatement: string }[];
  concepts: { id: string; title: string; goalSlug: string; goalStatement: string; mastered: boolean }[];
  entries: { id: number; text: string; subfieldId: string; rungName: string; mastered: boolean }[];
  subfields: { id: string; name: string; field: string; uncovered: number }[];
  sourceConcept: [number, string][];
  conceptEntry: [string, number, "full" | "part"][];
  links: [string, string, number][];
}
export const getMap = () => call<LearningMap>("/api/map");

// ---------- teach-back (F1–F2, the Feynman technique) ----------

export interface TeachGap {
  gap: string;
  /** Where to re-read: a section of today's lesson, or one of your sources. */
  place: { kind: "lesson" | "source"; label: string } | null;
}
export interface TeachAttempt {
  explanation: string;
  questions: string[];
  answers?: string[];
  result?: { score: number; feedback: string; gaps: TeachGap[]; misconception: string | null; /** Terms you used without explaining. */ jargon?: string[]; counted: boolean };
  appeal?: { originalScore: number } | null;
}
export interface TeachState {
  audience: { label: string; knows: string };
  rubric: string[];
  attempts: TeachAttempt[];
  /** The simplify pass: your three-sentence version and analogy, once graded. */
  simplify?: TeachSimplify | null;
  simplifyRubric?: string[];
}
export interface TeachSimplify {
  short: string;
  analogy: string;
  score: number;
  feedback: string;
}
/** Your best explanation of a concept so far. */
export interface KeptExplanation {
  conceptId: string;
  title: string;
  text: string;
  score: number;
  updatedAt: string;
  lastExplainedAt: string;
  /** Not explained for two weeks: worth explaining again from memory. */
  due: boolean;
}
export interface ReExplainResult {
  result: { score: number; feedback: string; gaps: TeachGap[]; jargon: string[]; counted: boolean };
  previous: { text: string; score: number };
  explanations: KeptExplanation[];
}
export const getExplanations = (slug: string) => call<{ explanations: KeptExplanation[]; rubric: string[] }>(`/api/goals/${encodeURIComponent(slug)}/explanations`);
export const reExplain = (conceptId: string, explanation: string) => send<ReExplainResult>("POST", `/api/explanations/${conceptId}/review`, { explanation });
export const teachSimplify = (sessionId: string, short: string, analogy: string) => send<{ simplify: TeachSimplify }>("POST", `/api/sessions/${sessionId}/teach-simplify`, { short, analogy });
type TeachReply = { attempt: TeachAttempt; attempts: TeachAttempt[] };
export const teachExplain = (sessionId: string, explanation: string) => send<TeachReply>("POST", `/api/sessions/${sessionId}/teach`, { explanation });
export const teachAnswer = (sessionId: string, answers: string[]) => send<TeachReply>("POST", `/api/sessions/${sessionId}/teach-answer`, { answers });
export const teachAppeal = (sessionId: string) => send<TeachReply>("POST", `/api/sessions/${sessionId}/teach-appeal`, {});

// Notebooks (NB1): the learner's notes, kept in the app.
export interface Notebook {
  id: number;
  /** "kept": the notes of a goal that was deleted. */
  kind: "general" | "goal" | "kept";
  title: string;
  goalSlug: string | null;
  /** The tutor may read this notebook. */
  tutorReads: boolean;
  notes: number;
  updatedAt: string | null;
}
export interface NoteOrigin {
  kind: "session" | "resource";
  label: string;
  sessionId?: string;
  conceptId?: string;
  resourceId?: number;
  /** Whose words the note holds when they aren't yours: a tutor reply you kept. */
  by?: "tutor";
  /** For a kept written answer: which of the session's check questions it answers. */
  check?: number;
  /** Where the passage was highlighted: the letters and digits just before and after it. */
  anchor?: { before: string; after: string };
}
export interface Note {
  id: number;
  notebookId: number;
  title: string;
  /** The editor's document. */
  doc: Record<string, unknown>;
  text: string;
  /** A passage the learner highlighted, and where. */
  quote: string | null;
  origin: NoteOrigin | null;
  tutorReads: boolean;
  /** "question": something you still want answered. "explanation": your own, kept from a written answer. */
  kind: "note" | "question" | "explanation";
  /** A question you've marked answered. */
  answered: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface NoteHit {
  id: number;
  notebookId: number;
  notebook: string;
  title: string;
  snippet: string;
  updatedAt: string;
}
export type NoteInput = Partial<Pick<Note, "title" | "doc" | "tutorReads" | "notebookId" | "answered">> & { quote?: string; origin?: NoteOrigin; kind?: "note" | "question" };

/**
 * Text written as a tutor writes it (paragraphs, lists, fenced code, **bold**, formulas between
 * `$…$`) as a note's document, so a reply kept in the notebook looks like the reply. Anything it
 * doesn't recognise stays as plain text.
 */
export function textToDoc(text: string): Record<string, unknown> {
  type Node = Record<string, unknown>;
  const inline = (line: string): Node[] => {
    const out: Node[] = [];
    // Formulas first (a formula on its own line is kept inline), then bold in what's left. A price's "$" is text.
    const parts = line.split(/(\$\$[^$]+\$\$)/g).flatMap((p) => (/^\$\$[^$]+\$\$$/.test(p) ? [{ tex: p.slice(2, -2) }] : mathParts(p)));
    for (const found of parts) {
      if ("tex" in found) {
        out.push({ type: "math", attrs: { tex: found.tex.replace(/\s+/g, " ").trim() } });
        continue;
      }
      const part = found.text;
      for (const piece of part.split(/(\*\*(?:\*(?!\*)|[^*\n])+?\*\*)/g)) {
        if (!piece) continue;
        const bold = /^\*\*(?:\*(?!\*)|[^*\n])+?\*\*$/.test(piece);
        out.push({ type: "text", text: bold ? piece.slice(2, -2) : piece, ...(bold ? { marks: [{ type: "bold" }] } : {}) });
      }
    }
    return out;
  };
  const paragraph = (line: string): Node => ({ type: "paragraph", ...(line.trim() ? { content: inline(line.trim()) } : {}) });
  const item = (line: string): Node => ({ type: "listItem", content: [paragraph(line)] });

  const content: Node[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) content.push(paragraph(buf.join(" ")));
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      // Fenced code: kept exactly, formulas and all.
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      content.push({ type: "codeBlock", ...(code.join("\n") ? { content: [{ type: "text", text: code.join("\n") }] } : {}) });
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const type = bullet ? "bulletList" : "orderedList";
      const last = content[content.length - 1];
      if (last?.type === type) (last.content as Node[]).push(item((bullet ?? numbered)![1]!));
      else content.push({ type, content: [item((bullet ?? numbered)![1]!)] });
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      content.push({ type: "heading", attrs: { level: 3 }, content: inline(heading[1]!.trim()) });
      continue;
    }
    if (!line.trim()) flush();
    else buf.push(line.trim());
  }
  flush();
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

async function sendAs<T>(method: "PUT" | "POST" | "PATCH" | "DELETE", path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new ApiError(data.message ?? `Request failed (${res.status}).`);
  return data as T;
}
export const listNotebooks = () => call<{ notebooks: Notebook[] }>("/api/notebooks").then((r) => r.notebooks);
/** A note in a list: its document is read when it's opened. */
export type NoteSummary = Omit<Note, "doc">;
export const getNotebook = (id: number) => call<{ notebook: Notebook; notes: NoteSummary[] }>(`/api/notebooks/${id}`);
export const getGoalNotebook = (slug: string) => call<{ notebook: Notebook; notes: NoteSummary[] }>(`/api/goals/${encodeURIComponent(slug)}/notebook`);
export const getNote = (id: number) => call<{ note: Note }>(`/api/notes/${id}`).then((r) => r.note);
export const setNotebookTutorReads = (id: number, tutorReads: boolean) => sendAs<{ notebook: Notebook }>("PATCH", `/api/notebooks/${id}`, { tutorReads }).then((r) => r.notebook);
export const addNote = (notebookId: number, input: NoteInput) => sendAs<{ note: Note }>("POST", `/api/notebooks/${notebookId}/notes`, input).then((r) => r.note);
export const updateNote = (id: number, input: NoteInput) => sendAs<{ note: Note }>("PUT", `/api/notes/${id}`, input).then((r) => r.note);
export const deleteNote = (id: number) => sendAs<{ ok: true }>("DELETE", `/api/notes/${id}`, {});
export const searchNotes = (q: string) => call<{ hits: NoteHit[] }>(`/api/notes?q=${encodeURIComponent(q)}`).then((r) => r.hits);

// The reader (RD1): a saved copy of a web article, to read and highlight in.
export interface SnapshotBlock {
  /** "figure": an image saved with the copy; its text is how the page describes it (often nothing). */
  type: "heading" | "paragraph" | "quote" | "code" | "item" | "figure";
  text: string;
  /** Has formulas, as TeX between `$…$` (or `$$…$$` on their own line). */
  math?: true;
  /** A figure's image, by its number among the copy's saved images. */
  image?: number;
}
/** Where a saved figure is served from (this computer; nothing is loaded from the web). */
/** `version` (when the copy was saved) keeps a new copy's figures from being shown as the old one's. */
export const snapshotImageUrl = (sourceId: number, image: number, version: string) => `/api/library/${sourceId}/snapshot/image/${image}?v=${encodeURIComponent(version)}`;
export interface Snapshot {
  sourceId: number;
  url: string | null;
  title: string;
  byline: string | null;
  site: string | null;
  published: string | null;
  retrievedAt: string;
  /** Downloaded from its link, or text you pasted. */
  via: "link" | "paste";
  blocks: SnapshotBlock[];
  words: number;
}
export interface SavedArticle {
  sourceId: number;
  title: string;
  words: number;
  site: string | null;
  retrievedAt: string;
}
/** Save a web article as a resource, with a copy to read. No model is called. */
export const addFromLink = (slug: string, url: string) => send<{ sources: LibrarySource[]; saved: SavedArticle }>("POST", `/api/goals/${encodeURIComponent(slug)}/library/link`, { url });
export const getSnapshot = (sourceId: number) => call<{ source: { id: number; title: string; url: string | null; goalSlug: string }; snapshot: Snapshot }>(`/api/library/${sourceId}/snapshot`);
/** Download a resource's link (again) as its saved copy. */
export const refreshSnapshot = (sourceId: number) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${sourceId}/snapshot`, {}).then(lib);
/** Use pasted text as a resource's saved copy (for pages that can't be downloaded). */
export const pasteSnapshot = (sourceId: number, text: string) => send<{ sources: LibrarySource[] }>("POST", `/api/library/${sourceId}/snapshot`, { text }).then(lib);

// Research spaces (RS1): a goal that owns its material.
export interface SpaceMaterial {
  sourceId: number;
  title: string;
  url: string | null;
  site: string | null;
  words: number;
  retrievedAt: string;
  /** The material's own headings, in order. */
  sections: { heading: string; words: number; /** The block of the copy it starts at. */ block: number }[];
}
export interface SpaceDepth {
  id: "gist" | "conversational" | "working" | "expert";
  label: string;
  /** What you can do at this depth. */
  can: string;
  target: Goal["targetLevel"];
  /** How many concepts (so, roughly, sessions) the path has. */
  concepts: [number, number];
  /** Planning the path once, and its sessions; null when it can't be estimated. */
  estimate: { plan: Estimate; sessions: Estimate } | null;
}
export interface SpaceView {
  material: SpaceMaterial[];
  depth: SpaceDepth["id"] | null;
  depths: SpaceDepth[];
  /** The model that plans and teaches, and whether it runs on this computer. */
  model: { ref: string; refs: string[]; local: boolean } | null;
  /** Asking the tutor about the document: the model that answers, whether it runs on this computer, and what one question would cost. */
  ask?: { estimate: Estimate | null; model: string; local: boolean } | null;
  /** What "Check my understanding" on a tutor reply costs. */
  check?: { estimate: Estimate | null } | null;
}
/** A turn of the conversation with the tutor beside a space's document (RN2). */
/** One sentence of a tutor's reply: with a quote it is what the document says (checked against the copy); without, the tutor's own explanation. */
export interface TutorSentence {
  text: string;
  quote: string | null;
  sourceId: number | null;
  title: string | null;
  where: string | null;
}
export interface SpaceMessage {
  id: number;
  role: "user" | "tutor";
  text: string;
  /** For a question: the passage it was about. */
  quote: string | null;
  /** For a reply: its sentences. One with a quote is what the document says, checked against the copy; one without is the tutor's own explanation. */
  sentences: TutorSentence[] | null;
  /** Sentences left out because their quote wasn't in the document. */
  dropped: number;
  /** For a reply: goals the tutor suggested, each of which can be started as a goal of its own. */
  goals: { title: string; why: string }[];
  /** For a reply: works of art it is about, looked up and shown under it. */
  artworks: { artist: string | null; title: string }[];
  /** For a reply: vectors the tutor asked to have drawn under it, as the lines of a block. */
  drawing?: string | null;
  /** For a reply: the term it defines (a few selected words, explained). Shown as a definition. */
  term: string | null;
  /** The document that term was selected in. */
  termSourceId: number | null;
  /** For a reply: you explained it back and had that checked. The latest try. */
  check: { explanation: string; score: number; feedback: string; /** This try is what the notebook now holds. */ kept: boolean; /** The note an explanation of this reply is kept as, from this try or an earlier one. */ noteId: number | null; model: string | null } | null;
  createdAt: string;
}
// Goals a tutor suggested (D67), for any goal or space: the ones started from it, and starting one. No model is called.
const suggestedPath = (slug: string) => `/api/goals/${encodeURIComponent(slug)}/suggested-goals`;
/** A goal started from a goal's or space's tutor, with how far it has got (no concepts until its roadmap is built). */
export interface StartedGoal {
  title: string;
  slug: string;
  mastered: number;
  total: number;
}
export const startedGoals = (slug: string) => call<{ started: StartedGoal[] }>(suggestedPath(slug)).then((r) => r.started);
/** Start a suggested goal. From a space's recommended goals, the sections it names become the goal's document. */
export const startSuggestedGoal = (slug: string, suggestion: { title: string; why: string; sections?: string[] }) =>
  send<{ slug: string; started: StartedGoal[] }>("POST", suggestedPath(slug), { title: suggestion.title, why: suggestion.why, ...(suggestion.sections?.length ? { sections: suggestion.sections } : {}) });
/** A goal recommended for understanding a space's document: the sections it comes from, and roughly how long it takes. */
export interface RecommendedGoal {
  title: string;
  why: string;
  sections: string[];
  hours: number | null;
}
/** A space's Goals tab: what was last recommended, what the tutor suggested, what was started, and what recommending costs. */
export interface SpaceGoals {
  recommended: { background: RecommendedGoal[]; ideas: RecommendedGoal[]; depth: string | null; createdAt: string } | null;
  suggested: { title: string; why: string }[];
  started: StartedGoal[];
  /** Where each of the document's sections is, by the name a goal gives it. */
  sections: { label: string; sourceId: number; block: number }[];
  depth: string | null;
  ask: { estimate: Estimate | null; model: string; local: boolean } | null;
}
const spaceGoalsPath = (slug: string) => `/api/goals/${encodeURIComponent(slug)}/space/goals`;
export const getSpaceGoals = (slug: string) => call<SpaceGoals>(spaceGoalsPath(slug));
export const recommendSpaceGoals = (slug: string) => send<SpaceGoals>("POST", spaceGoalsPath(slug), {});
const tutorPath = (slug: string) => `/api/goals/${encodeURIComponent(slug)}/space/tutor`;
export const getSpaceTutor = (slug: string) => call<{ messages: SpaceMessage[] }>(tutorPath(slug)).then((r) => r.messages);
/** Ask the tutor: a question, a selected passage to ask about, or a passage to have explained simply. Returns the two new turns. */
/**
 * The reply arrives sentence by sentence: `onSentence` is called with each one as soon as the model
 * has written it and its quote has been checked. Resolves with the two saved turns when it's done.
 */
export async function askSpaceTutor(
  slug: string,
  turn: { question?: string; selection?: { sourceId: number; text: string }; explain?: boolean },
  onSentence: (s: TutorSentence) => void,
): Promise<SpaceMessage[]> {
  const res = await fetch(tutorPath(slug), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...turn, stream: true }) });
  let messages: SpaceMessage[] | null = null;
  let failed: string | null = null;
  await readEvents(res, (name, data) => {
    if (name === "sentence") onSentence((data as { sentence: TutorSentence }).sentence);
    else if (name === "done") messages = (data as { messages: SpaceMessage[] }).messages;
    else if (name === "error") failed = (data as { message: string }).message;
  });
  if (failed || !messages) throw new ApiError(failed ?? "The tutor's reply was cut off. Ask again.");
  return messages;
}
/** Explain a tutor reply back and have it checked: the reply comes back with the check on it. */
export const checkSpaceUnderstanding = (slug: string, messageId: number, explanation: string) =>
  sendAs<{ message: SpaceMessage }>("POST", `${tutorPath(slug)}/${messageId}/check`, { explanation }).then((r) => r.message);
export const clearSpaceTutor = (slug: string) => sendAs<{ messages: SpaceMessage[] }>("DELETE", tutorPath(slug), {}).then((r) => r.messages);
// The tutor on a goal's page (D94): a conversation about the plan; a reply can propose changes to the roadmap, which the learner applies or puts aside.
export interface RoadmapProposal {
  /** What each change does. */
  lines: string[];
  status: "proposed" | "applied" | "discarded" | "stale";
  /** Why it could no longer be applied. */
  problem?: string;
}
export interface GoalMessage {
  id: number;
  role: "user" | "tutor";
  text: string;
  proposal: RoadmapProposal | null;
  /** A change was asked for, but none that works could be made, and why. */
  couldNot: string | null;
  createdAt: string;
}
export interface GoalTutorView {
  messages: GoalMessage[];
  /** What one question costs, and who answers; null without a model. */
  ask: { estimate: Estimate | null; model: string } | null;
}
/** The advisor (AD1, AD2): a tutor for planning what to learn. Its conversation, kept per learner, and what a reply costs (null without a model). */
export interface AdvisorView {
  messages: { role: "user" | "assistant"; text: string; ts: string }[];
  ask: { estimate: Estimate | null; model: string } | null;
}
export const advisor = () => call<AdvisorView>("/api/advisor");
/** Ask the advisor: streamed as a tutor's reply is; the turn is kept once it has finished. `signal` stops it. */
export async function askAdvisor(question: string, onDelta: (t: string) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch("/api/advisor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }), ...(signal ? { signal } : {}) });
  if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { message?: string }).message ?? `The advisor couldn't answer (${res.status}).`);
  let error: string | null = null;
  await readEvents(res, (name, data) => {
    if (name === "delta") onDelta((data as { text: string }).text);
    else if (name === "error") error = (data as { message: string }).message;
  });
  if (error) throw new ApiError(error);
}
/** Start a course the advisor proposed. No model is called. */
export const startAdvisedGoal = (g: { title: string; why: string }) => call<{ slug: string }>("/api/advisor/goals", { title: g.title, why: g.why });
export const clearAdvisor = () => sendAs<{ messages: [] }>("DELETE", "/api/advisor", {});

const goalTutorPath = (slug: string) => `/api/goals/${encodeURIComponent(slug)}/tutor`;
export const goalTutor = (slug: string) => call<GoalTutorView>(goalTutorPath(slug));
export const askGoalTutor = (slug: string, question: string) => call<{ messages: GoalMessage[] }>(goalTutorPath(slug), { question }).then((r) => r.messages);
/** Apply the changes a reply proposed, or put them aside. No model is called. */
export const settleRoadmapProposal = (slug: string, messageId: number, what: "apply" | "discard") => call<{ message: GoalMessage }>(`${goalTutorPath(slug)}/${messageId}/${what}`, {}).then((r) => r.message);
export const clearGoalTutor = (slug: string) => sendAs<{ messages: GoalMessage[] }>("DELETE", goalTutorPath(slug), {}).then((r) => r.messages);
/** Start a space from a link, or from a document's text. No model is called. */
export const createSpace = (input: ({ url: string } | { title: string; text: string }) & { /** How well you want to understand it. */ depth?: SpaceDepth["id"] }) => send<{ slug: string; /** The link already had a space: this is it. */ existing?: boolean }>("POST", "/api/spaces", input);
/** Add another link, file or pasted text to a space. No model is called. */
export const addSpaceMaterial = (slug: string, input: { url: string } | { title: string; text: string }) => send<{ material: SpaceMaterial[] }>("POST", `/api/goals/${encodeURIComponent(slug)}/space/material`, input);
export const getSpace = (slug: string) => call<SpaceView>(`/api/goals/${encodeURIComponent(slug)}/space`);
export const chooseSpaceDepth = (slug: string, depth: SpaceDepth["id"]) => send<{ depth: SpaceDepth["id"]; targetLevel: Goal["targetLevel"] }>("POST", `/api/goals/${encodeURIComponent(slug)}/space/depth`, { depth });

// ---------- the lesson queue (QU1) ----------

export interface QueueItem {
  id: string;
  goalSlug: string;
  goalStatement: string;
  learnerId: string;
  learnerName: string | null;
  conceptId: string;
  conceptTitle: string;
  context: string | null;
  state: "waiting" | "building" | "ready" | "failed";
  /** While building: what it is doing (planning, lesson, practice). */
  stage: string | null;
  /** Why it failed. */
  message: string | null;
}
export interface LessonQueueView {
  items: QueueItem[];
  /** Paused while models are being changed. */
  held: boolean;
}
export const getLessonQueue = () => call<LessonQueueView>("/api/lesson-queue");
export const queueLesson = (goal: string, conceptId: string, context: string | null = null) => sendAs<LessonQueueView>("POST", "/api/lesson-queue", { goal, conceptId, context });
export const unqueueLesson = (id: string) => sendAs<LessonQueueView>("DELETE", `/api/lesson-queue/${encodeURIComponent(id)}`, {});
export const retryQueuedLesson = (id: string) => sendAs<LessonQueueView>("POST", `/api/lesson-queue/${encodeURIComponent(id)}/retry`, {});
export const moveQueuedLesson = (id: string, by: -1 | 1) => sendAs<LessonQueueView>("POST", `/api/lesson-queue/${encodeURIComponent(id)}/move`, { by });
/** Hold the queue while models are changed (said again every 20 s while it lasts), or let it go. */
export const holdLessonQueue = (held: boolean) => sendAs<LessonQueueView>("POST", "/api/lesson-queue/hold", { held });
/** Something being created with the models now: changing them cancels it (D107). */
export interface InProgressItem {
  kind: "roadmap" | "lesson" | "queued";
  what: string;
}
export const getInProgress = () => call<{ items: InProgressItem[] }>("/api/in-progress").then((r) => r.items);
