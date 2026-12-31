import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { parseReport, type RunReport } from "./schema.ts";

export interface RunSummary { id: string; startedAt: string; agent: string | null; passed: number; failed: number; inconclusive: number }

function openDatabase(path: string): DatabaseSync {
  // Loaded lazily: importing node:sqlite costs startup time and prints an experimental warning.
  const original = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    if (!String(w).includes("SQLite")) (original as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    return new sqlite.DatabaseSync(path);
  } finally { process.emitWarning = original; }
}

/** Local run history. One row per run; the report itself is stored as validated JSON. */
export class RunStore {
  #db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = openDatabase(path);
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, started_at TEXT NOT NULL, agent TEXT,
        passed INTEGER NOT NULL, failed INTEGER NOT NULL, inconclusive INTEGER NOT NULL, report TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS runs_started ON runs (started_at);`);
  }
  save(run: RunReport): void {
    this.#db.prepare("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      run.id, run.startedAt, run.agent ? `${run.agent.name} (${run.agent.version})` : null,
      run.totals.passed, run.totals.failed, run.totals.inconclusive, JSON.stringify(run));
  }
  /** Accepts a full id, a unique prefix, `last`, or `last~N`. */
  get(ref: string): RunReport {
    const back = /^last(?:~(\d+))?$/.exec(ref);
    const rows = (back
      ? this.#db.prepare("SELECT id, report FROM runs ORDER BY started_at DESC, rowid DESC LIMIT 1 OFFSET ?").all(Number(back[1] ?? 0))
      : this.#db.prepare("SELECT id, report FROM runs WHERE substr(id, 1, ?) = ? LIMIT 2").all(ref.length, ref)
    ) as { id: string; report: string }[];
    if (rows.length === 0) throw new Error(`No stored run matches "${ref}".`);
    if (rows.length > 1) throw new Error(`"${ref}" matches more than one run; use more characters.`);
    let json: unknown;
    try { json = JSON.parse(rows[0]!.report); }
    catch { throw new Error(`Stored run ${rows[0]!.id} is corrupted and cannot be read.`); }
    return parseReport(json);
  }
  list(limit = 20): RunSummary[] {
    return this.#db.prepare(
      "SELECT id, started_at AS startedAt, agent, passed, failed, inconclusive FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?",
    ).all(limit) as unknown as RunSummary[];
  }
  /** Keeps the newest `keep` runs. */
  prune(keep: number): number {
    return Number(this.#db.prepare(
      "DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?)").run(keep).changes);
  }
  close(): void { this.#db.close(); }
}
