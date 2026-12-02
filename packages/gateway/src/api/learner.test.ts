import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, listen } from "../server.ts";
import { displayPath } from "./learner.ts";
import { statePath } from "../state/db.ts";
import { Store } from "../state/store.ts";

let home: string;
let store: Store;
let server: Server;
let base: string;
let revealed: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "om-learner-"));
  store = new Store(statePath(home));
  revealed = [];
  server = createGateway({
    home,
    store,
    streamer: { streamSimple: () => (async function* () {})() },
    reveal: async (dir) => {
      revealed.push(dir);
    },
  });
  base = `http://127.0.0.1:${await listen(server, 0)}`;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
  await rm(home, { recursive: true, force: true });
});

const send = (method: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const PROFILE = { name: "Ada", language: "en-US", timezone: "America/Chicago", slots: [{ weekday: 1, start: "07:30", minutes: 60 }] };
const GOAL = {
  kind: "competence",
  statement: "Become competent at linear algebra",
  why: "ML next term",
  weeklyHours: 6,
  selfEstimate: "some",
  targetLevel: "proficient",
  mode: "strict",
};

describe("learner API", () => {
  it("saves and returns the profile", async () => {
    expect(await (await fetch(`${base}/api/profile`)).json()).toEqual({ profile: null });
    const res = await send("PUT", "/api/profile", PROFILE);
    expect(res.status).toBe(200);
    expect((await res.json()).profile).toMatchObject({ name: "Ada", timezone: "America/Chicago", slots: [PROFILE.slots[0]] });
  });

  it("validates profile input", async () => {
    expect((await send("PUT", "/api/profile", { ...PROFILE, timezone: "Mars/Olympus" })).status).toBe(400);
    expect((await send("PUT", "/api/profile", { ...PROFILE, language: "not a language!" })).status).toBe(400);
    expect((await send("PUT", "/api/profile", { ...PROFILE, slots: [{ weekday: 9, start: "25:00", minutes: 1 }] })).status).toBe(400);
  });

  it("needs a profile before a goal", async () => {
    expect((await send("POST", "/api/goals", GOAL)).status).toBe(409);
  });

  it("creates a goal, inherits the profile language, and writes the workspace", async () => {
    await send("PUT", "/api/profile", PROFILE);
    const res = await send("POST", "/api/goals", GOAL);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.goal).toMatchObject({ slug: "become-competent-at-linear-algebra", language: "en-US", mode: "strict" });
    expect(body.workspace).toBe(join(home, "workspace", "goals", "become-competent-at-linear-algebra"));
    expect(await readFile(join(body.workspace, "GOAL.md"), "utf8")).toContain("ML next term");

    const list = await (await fetch(`${base}/api/goals`)).json();
    expect(list.goals).toHaveLength(1);
    const detail = await (await fetch(`${base}/api/goals/${body.goal.slug}`)).json();
    expect(detail).toMatchObject({ concepts: [], dueCards: 0, totalCards: 0 });
    expect((await fetch(`${base}/api/goals/nope`)).status).toBe(404);
  });

  it("reveals only the goal's own workspace folder", async () => {
    await send("PUT", "/api/profile", PROFILE);
    const { goal, workspace, workspaceDisplay } = await (await send("POST", "/api/goals", GOAL)).json();
    expect(workspaceDisplay).toBe(workspace); // temp dir is outside the home folder
    expect((await send("POST", `/api/goals/${goal.slug}/reveal`, {})).status).toBe(200);
    expect(revealed).toEqual([workspace]);
    expect((await send("POST", "/api/goals/nope/reveal", {})).status).toBe(404);
  });

  it("takes courses and exams with or without a date, and keeps a document to build from", async () => {
    await send("PUT", "/api/profile", PROFILE);
    expect((await send("POST", "/api/goals", { ...GOAL, kind: "course" })).status).toBe(201);
    expect((await send("POST", "/api/goals", { ...GOAL, statement: "Pass the exam", kind: "exam", deadline: "2027-05-10" })).status).toBe(201);
    // Any other goal can start from the learner's own document: stored as notes for the planner.
    const res = await send("POST", "/api/goals", { ...GOAL, statement: "Learn from my notes", sourceText: "Chapter 1: Vectors. Chapter 2: Matrices. Chapter 3: Eigenvalues." });
    expect(res.status).toBe(201);
    const { goal } = (await res.json()) as { goal: { slug: string } };
    const plan = (await (await fetch(`${base}/api/goals/${goal.slug}/plan`)).json()) as { sources: { kind: string; title: string }[] };
    expect(plan.sources).toMatchObject([{ kind: "notes", title: "Your document" }]);
  });
});

describe("displayPath", () => {
  it("abbreviates the home folder", () => {
    expect(displayPath("/Users/ada/.openmente/workspace", "/Users/ada")).toBe("~/.openmente/workspace");
    expect(displayPath("/Users/adam/x", "/Users/ada")).toBe("/Users/adam/x");
  });
});
