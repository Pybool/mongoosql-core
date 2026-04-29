import { Pool, PoolConfig } from 'pg';
import { SqlConfig, RawResult } from '../types';
import { BaseSqlAdapter } from './sql.base';

export class PostgresAdapter extends BaseSqlAdapter {
  readonly dialect = 'postgres' as const;
  private pool!: Pool;

  constructor(private config: SqlConfig) {
    super();
  }

  async connect(): Promise<void> {
    const cfg: PoolConfig = {
      host:     this.config.host,
      port:     this.config.port ?? 5432,
      user:     this.config.user,
      password: this.config.password,
      database: this.config.database,
      ssl:      this.config.ssl ? { rejectUnauthorized: false } : undefined,
    };
    this.pool = new Pool(cfg);
    const client = await this.pool.connect();
    client.release();
  }

  async disconnect(): Promise<void> {
    await this.pool.end();
  }

  protected async query(sql: string, params: any[]): Promise<any[]> {
    const result = await this.pool.query(sql, params);
    return result.rows;
  }

  protected async insertAndReturn(sql: string, params: any[], _table: string): Promise<Record<string, any>> {
    const result = await this.pool.query(`${sql} RETURNING *`, params);
    return result.rows[0];
  }

  async raw<T = Record<string, any>>(
    query: string | Record<string, any>,
    params: any[] = []
  ): Promise<RawResult<T>> {
    if (typeof query !== 'string') {
      throw new Error('PostgreSQL raw() requires a SQL string. Use $1, $2 ... for parameters.');
    }
    const result = await this.pool.query(query, params);
    return {
      rows:     result.rows as T[],
      rowCount: result.rowCount ?? result.rows.length,
      fields:   result.fields?.map((f) => f.name),
    };
  }
}
