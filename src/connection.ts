import { DbConfig, DbAdapter, RawResult } from './types';
import { MongoAdapter }    from './adapters/mongo.adapter';
import { PostgresAdapter } from './adapters/postgres.adapter';
import { MySQLAdapter }    from './adapters/mysql.adapter';
import { Model }           from './model';
import { MigrationRunner } from './migration/runner';
import { MigrateOptions }  from './migration/types';

// ─── Schema ───────────────────────────────────────────────────────────────────

export class Schema<T extends Record<string, any>> {
  readonly definition: import('./types').SchemaDefinition<T>;
  constructor(definition: import('./types').SchemaDefinition<T>) {
    this.definition = definition;
  }
}

// ─── Connection ───────────────────────────────────────────────────────────────

export class Connection {
  /** @internal — exposed for MigrationRunner access via CLI */
  readonly adapter: DbAdapter;

  private _models: Map<string, Model<any>> = new Map();

  constructor(adapter: DbAdapter) {
    this.adapter = adapter;
  }

  get dialect() {
    return this.adapter.dialect;
  }

  async connect(): Promise<this> {
    await this.adapter.connect();
    return this;
  }

  async disconnect(): Promise<void> {
    await this.adapter.disconnect();
  }

  // ── Models ───────────────────────────────────────────────────────────────────

  model<T extends Record<string, any>>(name: string, schema: Schema<T>): Model<T> {
    if (this._models.has(name)) return this._models.get(name) as Model<T>;
    const m = new Model<T>(name, schema.definition, this.adapter);
    this._models.set(name, m);
    return m;
  }

  async syncSchemas(): Promise<void> {
    for (const model of this._models.values()) {
      await model.syncSchema();
    }
  }

  // ── Raw ──────────────────────────────────────────────────────────────────────

  raw<T = Record<string, any>>(
    query: string | Record<string, any>,
    params?: any[]
  ): Promise<RawResult<T>> {
    return this.adapter.raw<T>(query, params);
  }

  // ── Migrations ───────────────────────────────────────────────────────────────

  /**
   * Programmatic migration API.
   *
   * @example
   * // Run all pending migrations
   * await db.migrate.up();
   *
   * // Roll back last batch
   * await db.migrate.down();
   *
   * // Show status table
   * await db.migrate.status();
   *
   * // Scaffold a new file
   * await db.migrate.generate('add status to users');
   */
  get migrate(): MigrationAPI {
    return new MigrationAPI(this.adapter);
  }
}

// ─── MigrationAPI ─────────────────────────────────────────────────────────────

class MigrationAPI {
  constructor(private adapter: DbAdapter) {}

  private runner(options: MigrateOptions = {}): MigrationRunner {
    return new MigrationRunner(this.adapter, options);
  }

  /** Run all pending migrations (or up to `options.to`) */
  up(options: MigrateOptions = {}): Promise<void> {
    return this.runner(options).up(options);
  }

  /** Roll back the last batch (or `options.steps` migrations) */
  down(options: MigrateOptions = {}): Promise<void> {
    return this.runner(options).down(options);
  }

  /** Print and return migration status */
  status(options: MigrateOptions = {}) {
    return this.runner(options).status();
  }

  /** Scaffold a new migration file */
  generate(name: string, migrationsDir = 'migrations'): string {
    const { generateMigration } = require('./migration/generate');
    return generateMigration(name, migrationsDir);
  }
}

// ─── createConnection factory ─────────────────────────────────────────────────

export async function createConnection(config: DbConfig): Promise<Connection> {
  let adapter: DbAdapter;

  if (config.engine === 'mongo') {
    adapter = new MongoAdapter(config.uri, config.database);
  } else if (config.engine === 'postgres') {
    adapter = new PostgresAdapter(config);
  } else if (config.engine === 'mysql') {
    adapter = new MySQLAdapter(config);
  } else {
    throw new Error(`Unsupported engine: ${(config as any).engine}`);
  }

  const conn = new Connection(adapter);
  await conn.connect();
  return conn;
}
