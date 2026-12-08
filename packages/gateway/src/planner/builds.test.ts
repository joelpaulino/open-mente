import { describe, expect, it } from "vitest";
import type { PlanView } from "../state/store.ts";
import { PlanBuilds, type BuildEnd, type BuildEvent } from "./builds.ts";

const plan = { id: 1 } as unknown as PlanView;
function deferred() {
  let end!: (e: BuildEnd) => void;
  const promise = new Promise<BuildEnd>((r) => (end = r));
  return { promise, end };
}

describe("PlanBuilds", () => {
  it("one build per goal: a second listener joins, hears the current stage, and both hear the end", async () => {
    const builds = new PlanBuilds();
    const d = deferred();
    let starts = 0;
    let progress!: (p: never) => void;
    const a: BuildEvent[] = [];
    const b: BuildEvent[] = [];
    const first = builds.build("g", (e) => a.push(e), (_s, onProgress) => {
      starts++;
      progress = onProgress as never;
      return d.promise;
    });
    progress({ stage: "thinking" } as never);
    const second = builds.build("g", (e) => b.push(e), () => {
      starts++;
      return d.promise;
    });
    expect(starts).toBe(1);
    expect(b).toEqual([{ type: "progress", progress: { stage: "thinking" } }]);
    expect(builds.status("g")).toEqual({ building: true, progress: { stage: "thinking" }, last: null });
    d.end({ type: "done", plan });
    await Promise.all([first, second]);
    expect(a.at(-1)).toEqual({ type: "done", plan });
    expect(b.at(-1)).toEqual({ type: "done", plan });
    expect(builds.status("g")).toEqual({ building: false, progress: null, last: { state: "done" } });
  });

  it("stops every build at once when the models change (D107), and doesn't list one that is stopping", async () => {
    const builds = new PlanBuilds();
    const started = ["g1", "g2"].map((id) =>
      builds.build(id, () => {}, (signal) => new Promise<BuildEnd>((r) => signal.addEventListener("abort", () => r({ type: "cancelled" }), { once: true }))),
    );
    expect(builds.building().sort()).toEqual(["g1", "g2"]);
    expect(builds.cancelAll()).toBe(2);
    expect(builds.building()).toEqual([]);
    await Promise.all(started);
    expect(builds.status("g1").last).toEqual({ state: "cancelled" });
    expect(builds.status("g2").last).toEqual({ state: "cancelled" });
  });

  it("goes on after its listener leaves, and remembers a failure until the next build", async () => {
    const builds = new PlanBuilds();
    const d = deferred();
    const heard: BuildEvent[] = [];
    const listener = (e: BuildEvent) => heard.push(e);
    const p = builds.build("g", listener, () => d.promise);
    builds.leave("g", listener);
    expect(builds.isBuilding("g")).toBe(true);
    d.end({ type: "error", message: "No luck.", problems: ["x"] });
    await p;
    expect(heard).toEqual([]);
    expect(builds.status("g").last).toEqual({ state: "failed", message: "No luck.", problems: ["x"] });
    const d2 = deferred();
    const p2 = builds.build("g", () => {}, () => d2.promise);
    expect(builds.status("g").last).toBeNull();
    d2.end({ type: "cancelled" });
    await p2;
    expect(builds.status("g").last).toEqual({ state: "cancelled" });
  });

  it("cancel aborts the build's signal; a start that throws is a failure, not a crash", async () => {
    const builds = new PlanBuilds();
    expect(builds.cancel("g")).toBe(false);
    const p = builds.build("g", () => {}, (signal) => new Promise<BuildEnd>((r) => signal.addEventListener("abort", () => r({ type: "cancelled" }))));
    expect(builds.cancel("g")).toBe(true);
    expect(builds.isStopping("g")).toBe(true);
    await builds.settled("g");
    await p;
    expect(builds.isBuilding("g")).toBe(false);
    await builds.build("h", () => {}, async () => {
      throw new Error("boom");
    });
    expect(builds.status("h").last).toEqual({ state: "failed", message: "boom" });
  });
});
