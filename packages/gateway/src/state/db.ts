import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { MIGRATIONS } from "./migrations.ts";

/**
 * Thin wrapper over `node:sqlite`. Bun implements the same module, so the gateway uses one
 * code path in dev (Node) and in the compiled desktop sidecar (Bun). Positional `?` params only.
 */
export class Db {
  readonly raw: DatabaseSync;
  #depth = 0;

  constructor(path: string) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    }
    const isNew = path === ":memory:" || !existsSync(path);
    this.raw = new DatabaseSync(path);
    if (isNew && path !== ":memory:") chmodSync(path, 0o600);
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    this.migrate();
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const r = this.raw.prepare(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  /** Run `fn` atomically. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.#depth > 0) {
      this.#depth++;
      try {
        return fn();
      } finally {
        this.#depth--;
      }
    }
    this.raw.exec("BEGIN IMMEDIATE");
    this.#depth = 1;
    try {
      const result = fn();
      this.raw.exec("COMMIT");
      return result;
    } catch (err) {
      this.raw.exec("ROLLBACK");
      throw err;
    } finally {
      this.#depth = 0;
    }
  }

  close(): void {
    this.raw.close();
  }

  /** Forward-only migrations tracked in `PRAGMA user_version`. */
  private migrate(): void {
    const current = (this.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0);
    if (current > MIGRATIONS.length) {
      throw new Error(
        `This OpenMente database is from a newer version (schema ${current}, this app knows ${MIGRATIONS.length}). Update the app.`,
      );
    }
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.tx(() => {
        this.raw.exec(MIGRATIONS[v]!);
        this.raw.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }
}

export const statePath = (home: string) => join(home, "state", "openmente.sqlite");
