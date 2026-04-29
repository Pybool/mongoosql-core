import mysql, { Pool, PoolOptions } from 'mysql2/promise';
import { SqlConfig, RawResult } from '../types';
import { BaseSqlAdapter } from './sql.base';

export class MySQLAdapter extends BaseSqlAdapter {
  readonly dialect = 'mysql' as const;
  private pool!: Pool;

  constructor(private config: SqlConfig) {
    super();
  }

  async connect(): Promise<void> {
    const opts: PoolOptions = {
      host:     this.config.host,
      port:     this.config.port ?? 3306,
      user:     this.config.user,
      password: this.config.password,
      database: this.config.database,
      ssl:      this.config.ssl ? {} : undefined,
    };
    this.pool = mysql.createPool(opts);
    const conn = await this.pool.getConnection();
    conn.release();
  }

  async disconnect(): Promise<void> {
    await this.pool.end();
  }

  protected async query(sql: string, params: any[]): Promise<any[]> {
    const [rows] = await this.pool.execute(sql, params);
    return rows as any[];
  }

  protected async insertAndReturn(sql: string, params: any[], table: string): Promise<Record<string, any>> {
    const [result] = await this.pool.execute(sql, params) as any;
    const [rows]   = await this.pool.execute(`SELECT * FROM \`${table}\` WHERE \`_id\` = ? LIMIT 1`, [result.insertId]) as any;
    return (rows as any[])[0];
  }

  async raw<T = Record<string, any>>(
    query: string | Record<string, any>,
    params: any[] = []
  ): Promise<RawResult<T>> {
    if (typeof query !== 'string') {
      throw new Error('MySQL raw() requires a SQL string. Use ? for parameters.');
    }
    const [rows, fields] = await this.pool.execute(query, params) as any;
    const rowArray = Array.isArray(rows) ? rows as T[] : [];
    return {
      rows:     rowArray,
      rowCount: (rows as any)?.affectedRows ?? rowArray.length,
      fields:   (fields as any[])?.map((f: any) => f.name),
    };
  }
}
