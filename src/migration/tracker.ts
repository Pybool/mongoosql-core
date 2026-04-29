import * as fs   from 'fs';
import * as path from 'path';
import { DbAdapter }       from '../types';
import { MigrationRecord } from './types';

const DEFAULT_COLLECTION = '_migrations';
const DEFAULT_LOCKFILE   = '.mongoosql-core-migrations.json';

export class MigrationTracker {
  private collection:   string;
  private lockfilePath: string;

  constructor(
    private adapter: DbAdapter,
    collection   = DEFAULT_COLLECTION,
    lockfilePath = DEFAULT_LOCKFILE
  ) {
    this.collection   = collection;
    this.lockfilePath = lockfilePath;
  }

  // ── Bootstrap ────────────────────────────────────────────────────────────────

  async bootstrap(): Promise<void> {
    const d = this.adapter.dialect;

    if (d === 'mongo') {
      // Ensure collection exists
      await this.adapter.ensureCollection(this.collection, {});
      return;
    }

    // SQL: create tracking table
    const q = (n: string) => d === 'postgres' ? `"${n}"` : `\`${n}\``;
    const idType = d === 'postgres'
      ? 'SERIAL PRIMARY KEY'
      : 'INT AUTO_INCREMENT PRIMARY KEY';

    await this.adapter.raw(
      `CREATE TABLE IF NOT EXISTS ${q(this.collection)} (
        ${q('id')}        ${idType},
        ${q('name')}      TEXT        NOT NULL UNIQUE,
        ${q('batch')}     INT         NOT NULL DEFAULT 1,
        ${q('appliedAt')} TIMESTAMP   NOT NULL DEFAULT NOW()
      )`,
      []
    );
  }

  // ── Read applied migrations ───────────────────────────────────────────────────

  async getApplied(): Promise<MigrationRecord[]> {
    if (this.adapter.dialect === 'mongo') {
      const docs = await this.adapter.find(this.collection, {}, { sort: { appliedAt: 1 } });
      return docs as MigrationRecord[];
    }

    const { rows } = await this.adapter.raw(
      this.adapter.dialect === 'postgres'
        ? `SELECT * FROM "${this.collection}" ORDER BY "appliedAt" ASC`
        : `SELECT * FROM \`${this.collection}\` ORDER BY \`appliedAt\` ASC`,
      []
    );
    return rows as MigrationRecord[];
  }

  async getAppliedNames(): Promise<Set<string>> {
    const records = await this.getApplied();
    return new Set(records.map((r) => r.name));
  }

  async getLastBatch(): Promise<number> {
    const records = await this.getApplied();
    return records.reduce((max, r) => Math.max(max, r.batch ?? 0), 0);
  }

  async getBatch(batchNumber: number): Promise<MigrationRecord[]> {
    const all = await this.getApplied();
    return all.filter((r) => r.batch === batchNumber);
  }

  // ── Record a migration as applied ────────────────────────────────────────────

  async markApplied(name: string, batch: number): Promise<void> {
    const record: MigrationRecord = { name, batch, appliedAt: new Date() };

    if (this.adapter.dialect === 'mongo') {
      await this.adapter.insertOne(this.collection, record as any);
    } else {
      const d = this.adapter.dialect;
      const q = (n: string) => d === 'postgres' ? `"${n}"` : `\`${n}\``;
      const p = (i: number) => d === 'postgres' ? `$${i}` : '?';
      await this.adapter.raw(
        `INSERT INTO ${q(this.collection)} (${q('name')}, ${q('batch')}, ${q('appliedAt')}) VALUES (${p(1)}, ${p(2)}, ${p(3)})`,
        [name, batch, record.appliedAt]
      );
    }

    this._writeLockfile(await this.getApplied());
  }

  // ── Remove a migration record (rollback) ─────────────────────────────────────

  async markReverted(name: string): Promise<void> {
    if (this.adapter.dialect === 'mongo') {
      await this.adapter.deleteOne(this.collection, { name } as any);
    } else {
      const d = this.adapter.dialect;
      const q = (n: string) => d === 'postgres' ? `"${n}"` : `\`${n}\``;
      const p = (i: number) => d === 'postgres' ? `$${i}` : '?';
      await this.adapter.raw(
        `DELETE FROM ${q(this.collection)} WHERE ${q('name')} = ${p(1)}`,
        [name]
      );
    }

    this._writeLockfile(await this.getApplied());
  }

  // ── Lockfile ─────────────────────────────────────────────────────────────────

  private _writeLockfile(records: MigrationRecord[]): void {
    try {
      const data = {
        generated:  new Date().toISOString(),
        migrations: records.map((r) => ({
          name:      r.name,
          batch:     r.batch,
          appliedAt: r.appliedAt,
        })),
      };
      fs.writeFileSync(this.lockfilePath, JSON.stringify(data, null, 2));
    } catch {
      // Non-fatal — lockfile is secondary to DB state
    }
  }

  readLockfile(): MigrationRecord[] | null {
    try {
      if (!fs.existsSync(this.lockfilePath)) return null;
      const data = JSON.parse(fs.readFileSync(this.lockfilePath, 'utf8'));
      return data.migrations ?? null;
    } catch {
      return null;
    }
  }
}
