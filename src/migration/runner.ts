import * as fs from "fs";
import * as path from "path";
import { DbAdapter } from "../types";
import { Migration, MigrateOptions, MigrationRecord } from "./types";
import { MigrationTracker } from "./tracker";
import { buildContext } from "./context";

// ─── Colours (no deps) ────────────────────────────────────────────────────────
const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};

export interface MigrationStatus {
  name: string;
  applied: boolean;
  appliedAt?: Date;
  batch?: number;
  filePath: string;
}

export class MigrationRunner {
  private tracker: MigrationTracker;
  private migrationsDir: string;

  constructor(
    private adapter: DbAdapter,
    options: MigrateOptions = {},
  ) {
    this.migrationsDir = path.resolve(options.migrationsDir ?? "migrations");
    this.tracker = new MigrationTracker(
      adapter,
      options.trackingCollection ?? "_migrations",
      options.lockfilePath ?? ".mongoosql-core-migrations.json",
    );
  }

  // ── Load migration files ──────────────────────────────────────────────────────

  private _loadFiles(): string[] {
    if (!fs.existsSync(this.migrationsDir)) {
      throw new Error(`Migrations directory not found: ${this.migrationsDir}`);
    }
    return fs
      .readdirSync(this.migrationsDir)
      .filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith(".d.ts"))
      .sort(); // lexicographic — 001-..., 002-... ensures order
  }

  private _nameFromFile(file: string): string {
    return path.basename(file, path.extname(file));
  }

  private async _loadMigration(file: string): Promise<Migration> {
    const fullPath = path.join(this.migrationsDir, file);

    // Register ts-node on the fly so .ts migrations can be require()'d directly
    if (fullPath.endsWith(".ts")) {
      try {
        require("ts-node").register({
          transpileOnly: true, // skip type-checking for speed
          skipProject: true,
          compilerOptions: { module: "commonjs" },
        });
      } catch {
        throw new Error(
          "ts-node is required to run .ts migrations — run: npm install -D ts-node",
        );
      }
    }

    const mod = require(fullPath);
    const migration: Migration = mod.default ?? mod;
    if (
      typeof migration.up !== "function" ||
      typeof migration.down !== "function"
    ) {
      throw new Error(`Migration "${file}" must export { up(ctx), down(ctx) }`);
    }
    return migration;
  }

  // ── up ───────────────────────────────────────────────────────────────────────

  async up(options: MigrateOptions = {}): Promise<void> {
    await this.tracker.bootstrap();

    const files = this._loadFiles();
    const applied = await this.tracker.getAppliedNames();
    const lastBatch = await this.tracker.getLastBatch();
    const batch = lastBatch + 1;
    const ctx = buildContext(this.adapter);

    const toRun = files.filter((f) => !applied.has(this._nameFromFile(f)));

    if (options.to) {
      const idx = toRun.findIndex((f) => this._nameFromFile(f) === options.to);
      if (idx === -1)
        throw new Error(
          `Migration "${options.to}" not found or already applied`,
        );
      toRun.splice(idx + 1);
    }

    if (!toRun.length) {
      console.log(c.dim("  Nothing to migrate — already up to date."));
      return;
    }

    console.log(
      c.bold(`\n  Running ${toRun.length} migration(s) [batch ${batch}]\n`),
    );

    for (const file of toRun) {
      const name = this._nameFromFile(file);
      process.stdout.write(`  ${c.cyan("↑")} ${name} … `);

      const t0 = Date.now();
      try {
        const migration = await this._loadMigration(file);
        await migration.up(ctx);
        await this.tracker.markApplied(name, batch);
        console.log(c.green(`done`) + c.dim(` (${Date.now() - t0}ms)`));
      } catch (err: any) {
        console.log(c.red("FAILED"));
        console.error(`\n  ${c.red("✗")} ${err?.message ?? err}\n`);
        throw err;
      }
    }

    console.log(`\n  ${c.green("✓")} Migration complete.\n`);
  }

  // ── down ─────────────────────────────────────────────────────────────────────

  async down(options: MigrateOptions = {}): Promise<void> {
    await this.tracker.bootstrap();

    const lastBatch = await this.tracker.getLastBatch();
    if (!lastBatch) {
      console.log(c.dim("  Nothing to roll back."));
      return;
    }

    const batchRecords = await this.tracker.getBatch(lastBatch);
    const steps = options.steps ?? batchRecords.length;
    const toRevert = batchRecords.slice(-steps).reverse(); // newest first

    const ctx = buildContext(this.adapter);

    console.log(
      c.bold(
        `\n  Rolling back ${toRevert.length} migration(s) [batch ${lastBatch}]\n`,
      ),
    );

    for (const record of toRevert) {
      const file = this._findFile(record.name);
      if (!file) {
        console.warn(
          c.yellow(
            `  ⚠  Migration file for "${record.name}" not found — skipping`,
          ),
        );
        continue;
      }

      process.stdout.write(`  ${c.yellow("↓")} ${record.name} … `);

      const t0 = Date.now();
      try {
        const migration = await this._loadMigration(file);
        await migration.down(ctx);
        await this.tracker.markReverted(record.name);
        console.log(c.green("done") + c.dim(` (${Date.now() - t0}ms)`));
      } catch (err: any) {
        console.log(c.red("FAILED"));
        console.error(`\n  ${c.red("✗")} ${err?.message ?? err}\n`);
        throw err;
      }
    }

    console.log(`\n  ${c.green("✓")} Rollback complete.\n`);
  }

  // ── status ───────────────────────────────────────────────────────────────────

  async status(): Promise<MigrationStatus[]> {
    await this.tracker.bootstrap();

    const files = this._loadFiles();
    const applied = await this.tracker.getApplied();
    const appliedMap = new Map(applied.map((r) => [r.name, r]));

    const statuses: MigrationStatus[] = files.map((file) => {
      const name = this._nameFromFile(file);
      const record = appliedMap.get(name);
      return {
        name,
        applied: !!record,
        appliedAt: record?.appliedAt,
        batch: record?.batch,
        filePath: path.join(this.migrationsDir, file),
      };
    });

    this._printStatus(statuses);
    return statuses;
  }

  private _printStatus(statuses: MigrationStatus[]): void {
    if (!statuses.length) {
      console.log(c.dim("\n  No migration files found.\n"));
      return;
    }

    console.log(c.bold("\n  Migration Status\n"));
    console.log(
      `  ${"NAME".padEnd(50)} ${"STATUS".padEnd(12)} ${"BATCH".padEnd(7)} APPLIED AT`,
    );
    console.log(`  ${"─".repeat(90)}`);

    for (const s of statuses) {
      const status = s.applied ? c.green("applied") : c.yellow("pending");
      const batch = s.batch ? String(s.batch).padEnd(7) : "─".padEnd(7);
      const appliedAt = s.appliedAt
        ? new Date(s.appliedAt).toLocaleString()
        : c.dim("─");
      console.log(
        `  ${s.name.padEnd(50)} ${status.padEnd(20)} ${batch} ${appliedAt}`,
      );
    }

    const pending = statuses.filter((s) => !s.applied).length;
    const napplied = statuses.filter((s) => s.applied).length;
    console.log(
      `\n  ${c.green(String(napplied))} applied · ${c.yellow(String(pending))} pending\n`,
    );
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  private _findFile(name: string): string | null {
    const files = this._loadFiles();
    return files.find((f) => this._nameFromFile(f) === name) ?? null;
  }
}
