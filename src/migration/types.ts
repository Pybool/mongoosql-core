import { FieldDefinition } from '../types';

// ─── Migration file contract ───────────────────────────────────────────────────

export interface Migration {
  /** Human-readable description shown in logs */
  description?: string;

  /**
   * Apply the migration (up).
   * Receives a MigrationContext with schema helpers + raw escape hatch.
   */
  up(ctx: MigrationContext): Promise<void>;

  /**
   * Revert the migration (down).
   * Must be the exact inverse of up().
   */
  down(ctx: MigrationContext): Promise<void>;
}

// ─── Context passed into every migration ──────────────────────────────────────

export interface MigrationContext {
  /** The active DB engine */
  dialect: 'mongo' | 'postgres' | 'mysql';

  // ── Schema helpers ───────────────────────────────────────────────────────────

  /** Add a column/field to an existing collection or table */
  addField(
    collection: string,
    field: string,
    definition: FieldDefinition
  ): Promise<void>;

  /** Remove a column/field from a collection or table */
  removeField(collection: string, field: string): Promise<void>;

  /** Rename a column/field */
  renameField(
    collection: string,
    oldName: string,
    newName: string
  ): Promise<void>;

  /** Change the type of a column (SQL only — no-op on MongoDB) */
  changeFieldType(
    collection: string,
    field: string,
    definition: FieldDefinition
  ): Promise<void>;

  /** Create a new collection or table */
  createCollection(
    collection: string,
    fields: Record<string, FieldDefinition>
  ): Promise<void>;

  /** Drop a collection or table entirely */
  dropCollection(collection: string): Promise<void>;

  // ── Index helpers ────────────────────────────────────────────────────────────

  /** Add an index on one or more fields */
  addIndex(
    collection: string,
    fields: string[],
    options?: IndexOptions
  ): Promise<void>;

  /** Drop an index by name */
  dropIndex(collection: string, indexName: string): Promise<void>;

  // ── Raw escape hatch ─────────────────────────────────────────────────────────

  /**
   * Execute any raw query.
   * - SQL:     raw('ALTER TABLE users ADD COLUMN ...', [])
   * - MongoDB: raw({ find: 'users', filter: {} })
   */
  raw(
    query: string | Record<string, any>,
    params?: any[]
  ): Promise<{ rows: any[]; rowCount: number }>;
}

export interface IndexOptions {
  unique?: boolean;
  name?: string;   // custom index name — auto-generated if omitted
}

// ─── Migration record (stored in DB) ──────────────────────────────────────────

export interface MigrationRecord {
  name:      string;   // e.g. "001-add-status-to-users"
  appliedAt: Date;
  batch:     number;   // group number — all migrations in one `up` share a batch
}

// ─── Runner options ────────────────────────────────────────────────────────────

export interface MigrateOptions {
  /** Directory containing migration files. Default: ./migrations */
  migrationsDir?: string;
  /** Collection/table name for tracking state. Default: _migrations */
  trackingCollection?: string;
  /** Path to the lockfile. Default: .mongoosql-core-migrations.json */
  lockfilePath?: string;
  /** Only run migrations up to and including this name */
  to?: string;
  /** Number of migrations to roll back (default: 1 batch) */
  steps?: number;
}
