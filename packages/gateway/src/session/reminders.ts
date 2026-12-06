import { Cron } from "croner";
import type { Config } from "../config.ts";
import type { Learner, Store } from "../state/store.ts";
import { buildBlueprint, nextSlot } from "./blueprint.ts";

/** How long before a study time its reminder goes out. */
export const SESSION_LEAD_MIN = 15;
/** Flashcard reminders: at most once a day, in waking hours, when at least this many are due. */
export const REVIEWS_MIN_DUE = 5;
const REVIEW_HOURS = { from: 9, to: 21 };

export interface Reminder {
  key: string;
  title: string;
  body: string;
}

/**
 * Desktop reminders (P3, decided 2026-12-01: desktop notifications first, chat apps later). The
 * gateway decides what to say and when; the desktop shell shows it as a native notification.
 */
export class Reminders {
  readonly #store: Store;
  readonly #config: () => Promise<Config>;
  readonly #notify: (r: Reminder) => void;
  readonly #now: () => Date;
  #cron: Cron | null = null;

  constructor(opts: { store: Store; config: () => Promise<Config>; notify: (r: Reminder) => void; now?: () => Date }) {
    this.#store = opts.store;
    this.#config = opts.config;
    this.#notify = opts.notify;
    this.#now = opts.now ?? (() => new Date());
  }

  start(): void {
    this.#cron = new Cron("* * * * *", { protect: true }, () => void this.tick().catch((err: Error) => console.error(`[reminders] ${err.message}`)));
  }

  stop(): void {
    this.#cron?.stop();
  }

  /** What's due now and not sent yet. Exposed for tests. */
  async due(): Promise<Reminder[]> {
    const config = await this.#config();
    const now = this.#now();
    // Each learner is reminded of their own study times and reviews (D99); with more than one, a reminder says whose it is.
    const learners = this.#store.listLearners();
    return learners.flatMap((l) => this.#dueFor(l, config, now, learners.length > 1));
  }

  #dueFor(profile: Learner, config: Config, now: Date, named: boolean): Reminder[] {
    const whose = named ? `${profile.name?.trim() || "You"}: ` : "";
    const goals = this.#store.goalsOf(profile.id).filter((g) => g.status === "active" && !g.space && this.#store.concepts(g.id).length > 0);
    if (goals.length === 0) return [];
    const out: Reminder[] = [];

    if (config.reminders.sessions) {
      // The first slot starting from now: nextSlot also returns one that began up to 30 minutes
      // ago, which would hide a second study time shortly after it.
      const slot = nextSlot(profile, new Date(now.getTime() + 30 * 60_000));
      const until = slot ? (new Date(slot.start).getTime() - now.getTime()) / 60_000 : Infinity;
      if (slot && until > 0 && until <= SESSION_LEAD_MIN) {
        const time = new Intl.DateTimeFormat(profile.language || "en", { timeZone: profile.timezone, hour: "numeric", minute: "2-digit" }).format(new Date(slot.start));
        // What the session will actually teach (maintenance goals refresh the stalest concept).
        const next = goals.flatMap((g) => {
          // A session the learner chose to study ("Study") is what's coming, not the roadmap's next concept.
          const current = this.#store.currentSession(g.id);
          const prepared = current && (current.status === "ready" || current.status === "active") ? (current.blueprint as { chosen?: boolean; focus?: { title: string } | null }) : null;
          const focus = prepared?.chosen ? (prepared.focus ?? null) : buildBlueprint(this.#store, g.id, now).focus;
          return focus ? [`${focus.title} (${g.statement})`] : [];
        });
        out.push({
          // Two learners can share a study time or a day: the key is the learner's.
          key: `${profile.id}:session:${slot.start}`,
          title: `${whose}Lesson at ${time}`,
          body: next.length === 1 ? `Up next: ${next[0]}.` : next.length > 1 ? `${next.length} goals have something up next.` : "Time for reviews and practice.",
        });
      }
    }

    if (config.reminders.reviews) {
      const local = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", { timeZone: profile.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
          .formatToParts(now)
          .map((p) => [p.type, p.value]),
      );
      const hour = Number(local.hour);
      const dueCards = goals.reduce((n, g) => n + this.#store.dueCards(g.id, 500).length, 0);
      if (hour >= REVIEW_HOURS.from && hour < REVIEW_HOURS.to && dueCards >= REVIEWS_MIN_DUE) {
        out.push({ key: `${profile.id}:reviews:${local.year}-${local.month}-${local.day}`, title: `${whose}${dueCards} flashcards due`, body: "A few minutes of review keeps them fresh." });
      }
    }

    return out.filter((r) => !this.#store.db.get("SELECT 1 FROM reminders_sent WHERE key = ?", r.key));
  }

  async tick(): Promise<Reminder[]> {
    // Keys only matter for a day or so; keep the table small.
    this.#store.db.run("DELETE FROM reminders_sent WHERE ts < ?", new Date(this.#now().getTime() - 30 * 86_400_000).toISOString());
    const due = await this.due();
    for (const r of due) {
      this.#store.db.run("INSERT OR IGNORE INTO reminders_sent (key, ts) VALUES (?, ?)", r.key, this.#now().toISOString());
      this.#notify(r);
    }
    return due;
  }
}

/** The line the desktop shell turns into a notification. One line of JSON; no newlines inside. */
export const notifyLine = (r: Reminder) => `OPENMENTE_NOTIFY ${JSON.stringify({ title: r.title, body: r.body })}\n`;
