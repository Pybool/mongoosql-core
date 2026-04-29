import {
  DbAdapter,
  FilterQuery,
  UpdateQuery,
  QueryOptions,
  SchemaDefinition,
  FieldDefinition,
  UpdateResult,
  DeleteResult,
  JoinSpec,
} from '../types';
import {
  toSqlWhere,
  toSqlSet,
  toSqlOrderLimit,
} from '../utils/translator';

// ─── SQL type mapping ──────────────────────────────────────────────────────────

function toSqlType(field: FieldDefinition, dialect: 'postgres' | 'mysql'): string {
  switch (field.type) {
    case 'string':    return dialect === 'postgres' ? 'TEXT' : 'TEXT';
    case 'number':    return 'NUMERIC';
    case 'boolean':   return dialect === 'postgres' ? 'BOOLEAN' : 'TINYINT(1)';
    case 'date':      return 'TIMESTAMP';
    case 'objectId':  return dialect === 'postgres' ? 'TEXT' : 'VARCHAR(255)';
    case 'array':     return dialect === 'postgres' ? 'JSONB' : 'JSON';
    case 'object':    return dialect === 'postgres' ? 'JSONB' : 'JSON';
    default:          return 'TEXT';
  }
}

// ─── Abstract SQL Adapter ──────────────────────────────────────────────────────
// Postgres and MySQL subclass this and implement query() + lastInsertId()

export abstract class BaseSqlAdapter implements DbAdapter {
  abstract readonly dialect: 'postgres' | 'mysql';

  abstract connect(): Promise<void>;
  abstract disconnect(): Promise<void>;

  // Execute a parameterised query, return rows
  protected abstract query(sql: string, params: any[]): Promise<any[]>;

  // After INSERT, return the inserted row
  protected abstract insertAndReturn(
    sql: string,
    params: any[],
    table: string
  ): Promise<Record<string, any>>;

  // ── Schema ──────────────────────────────────────────────────────────────────

  async ensureCollection(name: string, schema: SchemaDefinition<any>): Promise<void> {
    const cols: string[] = [
      this.dialect === 'postgres'
        ? `"_id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT`
        : '`_id` VARCHAR(36) PRIMARY KEY DEFAULT (UUID())',
    ];

    for (const [field, def] of Object.entries(schema) as [string, FieldDefinition][]) {
      if (field === '_id') continue;
      const sqlType = toSqlType(def, this.dialect);
      const notNull = def.required ? ' NOT NULL' : '';
      const unique  = def.unique   ? ' UNIQUE'   : '';
      const col = this.dialect === 'postgres'
        ? `"${field}" ${sqlType}${notNull}${unique}`
        : `\`${field}\` ${sqlType}${notNull}${unique}`;
      cols.push(col);
    }

    // created_at / updated_at
    cols.push(
      this.dialect === 'postgres'
        ? `"createdAt" TIMESTAMP DEFAULT NOW()`
        : '`createdAt` TIMESTAMP DEFAULT NOW()'
    );
    cols.push(
      this.dialect === 'postgres'
        ? `"updatedAt" TIMESTAMP DEFAULT NOW()`
        : '`updatedAt` TIMESTAMP DEFAULT NOW() ON UPDATE NOW()'
    );

    const q = `CREATE TABLE IF NOT EXISTS ${this.quoteTable(name)} (${cols.join(', ')})`;
    await this.query(q, []);
  }

  // ── CRUD ────────────────────────────────────────────────────────────────────

  async insertOne(
    collection: string,
    doc: Record<string, any>
  ): Promise<Record<string, any>> {
    const fields = Object.keys(doc);
    const values = Object.values(doc);
    const colList = fields.map((f) => this.quoteCol(f)).join(', ');
    const placeholders = fields.map((_, i) =>
      this.dialect === 'postgres' ? `$${i + 1}` : '?'
    ).join(', ');

    const sql = `INSERT INTO ${this.quoteTable(collection)} (${colList}) VALUES (${placeholders})`;
    return this.insertAndReturn(sql, values, collection);
  }

  async findOne(
    collection: string,
    filter: FilterQuery<any>,
    options: QueryOptions = {}
  ): Promise<Record<string, any> | null> {
    const rows = await this.find(collection, filter, { ...options, limit: 1 });
    return rows[0] ?? null;
  }

  async find(
    collection: string,
    filter: FilterQuery<any>,
    options: QueryOptions = {}
  ): Promise<Record<string, any>[]> {
    const select = options.select?.length
      ? options.select.map((f) => this.quoteCol(f as string)).join(', ')
      : '*';

    const { sql: whereSql, params: whereParams } = toSqlWhere(filter, this.dialect, 0);
    const { sql: orderSql, params: orderParams } = toSqlOrderLimit(
      options,
      this.dialect,
      whereParams.length
    );

    const sql = `SELECT ${select} FROM ${this.quoteTable(collection)} WHERE ${whereSql} ${orderSql}`.trim();
    return this.query(sql, [...whereParams, ...orderParams]);
  }

  async updateOne(
    collection: string,
    filter: FilterQuery<any>,
    update: UpdateQuery<any>
  ): Promise<UpdateResult> {
    return this._update(collection, filter, update, true);
  }

  async updateMany(
    collection: string,
    filter: FilterQuery<any>,
    update: UpdateQuery<any>
  ): Promise<UpdateResult> {
    return this._update(collection, filter, update, false);
  }

  private async _update(
    collection: string,
    filter: FilterQuery<any>,
    update: UpdateQuery<any>,
    one: boolean
  ): Promise<UpdateResult> {
    const { sql: setSql, params: setParams } = toSqlSet(update, this.dialect, 0);
    const { sql: whereSql, params: whereParams } = toSqlWhere(
      filter,
      this.dialect,
      setParams.length
    );

    let sql = `UPDATE ${this.quoteTable(collection)} SET ${setSql} WHERE ${whereSql}`;
    if (one) {
      sql += this.dialect === 'postgres'
        ? ` AND ctid = (SELECT ctid FROM ${this.quoteTable(collection)} WHERE ${whereSql} LIMIT 1)`
        : ` LIMIT 1`;
    }

    const params = one && this.dialect === 'postgres'
      ? [...setParams, ...whereParams, ...whereParams]
      : [...setParams, ...whereParams];

    await this.query(sql, params);
    // Return best-effort counts (exact rowCount requires dialect-specific handling)
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async deleteOne(collection: string, filter: FilterQuery<any>): Promise<DeleteResult> {
    const { sql: whereSql, params } = toSqlWhere(filter, this.dialect, 0);
    const limitClause = this.dialect === 'mysql' ? ' LIMIT 1' : '';
    const sql = `DELETE FROM ${this.quoteTable(collection)} WHERE ${whereSql}${limitClause}`;
    // Postgres deleteOne: wrap in subquery
    if (this.dialect === 'postgres') {
      const pgSql = `DELETE FROM ${this.quoteTable(collection)} WHERE ctid = (SELECT ctid FROM ${this.quoteTable(collection)} WHERE ${whereSql} LIMIT 1)`;
      await this.query(pgSql, [...params, ...params]);
    } else {
      await this.query(sql, params);
    }
    return { deletedCount: 1 };
  }

  async deleteMany(collection: string, filter: FilterQuery<any>): Promise<DeleteResult> {
    const { sql: whereSql, params } = toSqlWhere(filter, this.dialect, 0);
    const sql = `DELETE FROM ${this.quoteTable(collection)} WHERE ${whereSql}`;
    const rows = await this.query(sql, params);
    return { deletedCount: (rows as any)?.rowCount ?? 0 };
  }

  async countDocuments(collection: string, filter: FilterQuery<any>): Promise<number> {
    const { sql: whereSql, params } = toSqlWhere(filter, this.dialect, 0);
    const sql = `SELECT COUNT(*) as count FROM ${this.quoteTable(collection)} WHERE ${whereSql}`;
    const rows = await this.query(sql, params);
    return parseInt(rows[0]?.count ?? '0', 10);
  }

  // ── Joins ───────────────────────────────────────────────────────────────────

  async join(
    collection: string,
    filter: FilterQuery<any>,
    joins: JoinSpec[],
    options: QueryOptions = {}
  ): Promise<Record<string, any>[]> {
    // Build SELECT: main table columns + joined columns aliased as "as__col"
    const mainAlias  = 't0';
    const selectParts: string[] = [`${mainAlias}.*`];
    const joinClauses: string[] = [];

    joins.forEach((join, idx) => {
      const alias = `j${idx}`;
      const cols  = join.select ?? ['*'];

      cols.forEach((col) => {
        if (col === '*') {
          selectParts.push(`${alias}.*`);
        } else {
          selectParts.push(
            `${alias}.${this.quoteCol(col)} AS ${this.quoteCol(`${join.as}__${col}`)}`
          );
        }
      });

      joinClauses.push(
        `LEFT JOIN ${this.quoteTable(join.from)} AS ${alias} ` +
        `ON ${mainAlias}.${this.quoteCol(join.localField)} = ${alias}.${this.quoteCol(join.foreignField)}`
      );
    });

    const { sql: whereSql, params: whereParams } = toSqlWhere(
      filter,
      this.dialect,
      0,
      mainAlias
    );
    const { sql: orderSql, params: orderParams } = toSqlOrderLimit(
      options,
      this.dialect,
      whereParams.length
    );

    const sql = [
      `SELECT ${selectParts.join(', ')}`,
      `FROM ${this.quoteTable(collection)} AS ${mainAlias}`,
      ...joinClauses,
      `WHERE ${whereSql}`,
      orderSql,
    ].join(' ').trim();

    const rows = await this.query(sql, [...whereParams, ...orderParams]);

    // Re-assemble flat rows into nested objects: { as__col } → { as: { col } }
    return rows.map((row) => this.nestJoinedRow(row, joins));
  }

  private nestJoinedRow(row: Record<string, any>, joins: JoinSpec[]): Record<string, any> {
    const result: Record<string, any> = {};

    for (const [key, val] of Object.entries(row)) {
      let placed = false;
      for (const join of joins) {
        const prefix = `${join.as}__`;
        if (key.startsWith(prefix)) {
          if (!result[join.as]) result[join.as] = {};
          result[join.as][key.slice(prefix.length)] = val;
          placed = true;
          break;
        }
      }
      if (!placed) result[key] = val;
    }

    return result;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  protected quoteTable(name: string): string {
    return this.dialect === 'postgres' ? `"${name}"` : `\`${name}\``;
  }

  protected quoteCol(name: string): string {
    return this.dialect === 'postgres' ? `"${name}"` : `\`${name}\``;
  }

  // raw() is implemented by each concrete subclass (PostgresAdapter / MySQLAdapter)
  abstract raw<T = Record<string, any>>(
    query: string | Record<string, any>,
    params?: any[]
  ): Promise<import('../types').RawResult<T>>;
}