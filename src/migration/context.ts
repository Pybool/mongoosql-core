import { DbAdapter, FieldDefinition } from '../types';
import { MigrationContext, IndexOptions } from './types';

// ─── SQL type mapping (reused from sql.base, inlined to avoid import cycles) ──

function toSqlType(def: FieldDefinition, dialect: 'postgres' | 'mysql'): string {
  switch (def.type) {
    case 'string':   return 'TEXT';
    case 'number':   return 'NUMERIC';
    case 'boolean':  return dialect === 'postgres' ? 'BOOLEAN' : 'TINYINT(1)';
    case 'date':     return 'TIMESTAMP';
    case 'objectId': return dialect === 'postgres' ? 'TEXT' : 'VARCHAR(255)';
    case 'array':    return dialect === 'postgres' ? 'JSONB' : 'JSON';
    case 'object':   return dialect === 'postgres' ? 'JSONB' : 'JSON';
    default:         return 'TEXT';
  }
}

function q(name: string, dialect: 'postgres' | 'mysql'): string {
  return dialect === 'postgres' ? `"${name}"` : `\`${name}\``;
}

// ─── Context factory ──────────────────────────────────────────────────────────

export function buildContext(adapter: DbAdapter): MigrationContext {
  const dialect = adapter.dialect;

  // ── raw ─────────────────────────────────────────────────────────────────────
  async function raw(
    query: string | Record<string, any>,
    params: any[] = []
  ): Promise<{ rows: any[]; rowCount: number }> {
    const result = await adapter.raw(query, params);
    return { rows: result.rows, rowCount: result.rowCount };
  }

  // ── addField ─────────────────────────────────────────────────────────────────
  async function addField(
    collection: string,
    field: string,
    def: FieldDefinition
  ): Promise<void> {
    if (dialect === 'mongo') {
      // MongoDB is schemaless — addField is a no-op unless a default is set,
      // in which case we backfill existing documents.
      if (def.default !== undefined) {
        const value = typeof def.default === 'function' ? def.default() : def.default;
        await adapter.raw({
          update:   collection,
          updates:  [{ q: {}, u: { $set: { [field]: value } }, multi: true }],
        });
      }
      return;
    }

    const sqlType = toSqlType(def, dialect);
    const notNull = def.required && def.default === undefined ? ' NOT NULL' : '';
    const unique  = def.unique ? ' UNIQUE' : '';

    let defaultClause = '';
    if (def.default !== undefined) {
      const val = typeof def.default === 'function' ? def.default() : def.default;
      defaultClause = ` DEFAULT ${typeof val === 'string' ? `'${val}'` : val}`;
    }

    await raw(
      `ALTER TABLE ${q(collection, dialect)} ADD COLUMN ${q(field, dialect)} ${sqlType}${defaultClause}${notNull}${unique}`
    );
  }

  // ── removeField ──────────────────────────────────────────────────────────────
  async function removeField(collection: string, field: string): Promise<void> {
    if (dialect === 'mongo') {
      await adapter.raw({
        update:  collection,
        updates: [{ q: {}, u: { $unset: { [field]: '' } }, multi: true }],
      });
      return;
    }

    if (dialect === 'mysql') {
      await raw(`ALTER TABLE ${q(collection, dialect)} DROP COLUMN ${q(field, dialect)}`);
    } else {
      await raw(`ALTER TABLE ${q(collection, dialect)} DROP COLUMN ${q(field, dialect)}`);
    }
  }

  // ── renameField ──────────────────────────────────────────────────────────────
  async function renameField(
    collection: string,
    oldName: string,
    newName: string
  ): Promise<void> {
    if (dialect === 'mongo') {
      await adapter.raw({
        update:  collection,
        updates: [{ q: {}, u: { $rename: { [oldName]: newName } }, multi: true }],
      });
      return;
    }

    if (dialect === 'postgres') {
      await raw(
        `ALTER TABLE ${q(collection, dialect)} RENAME COLUMN ${q(oldName, dialect)} TO ${q(newName, dialect)}`
      );
    } else {
      // MySQL RENAME COLUMN requires 8.0+; use CHANGE for broader compat
      // We need the column definition — fetch it first
      const rows = await raw(
        `SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = ?
           AND COLUMN_NAME = ?`,
        [collection, oldName]
      );
      if (!rows.rows.length) throw new Error(`Column "${oldName}" not found in "${collection}"`);
      const { COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT } = rows.rows[0];
      const nullable  = IS_NULLABLE === 'YES' ? 'NULL' : 'NOT NULL';
      const defaultSql = COLUMN_DEFAULT !== null ? ` DEFAULT '${COLUMN_DEFAULT}'` : '';
      await raw(
        `ALTER TABLE \`${collection}\` CHANGE \`${oldName}\` \`${newName}\` ${COLUMN_TYPE} ${nullable}${defaultSql}`
      );
    }
  }

  // ── changeFieldType ───────────────────────────────────────────────────────────
  async function changeFieldType(
    collection: string,
    field: string,
    def: FieldDefinition
  ): Promise<void> {
    if (dialect === 'mongo') return; // schemaless

    const sqlType = toSqlType(def, dialect);

    if (dialect === 'postgres') {
      await raw(
        `ALTER TABLE ${q(collection, dialect)} ALTER COLUMN ${q(field, dialect)} TYPE ${sqlType} USING ${q(field, dialect)}::${sqlType}`
      );
    } else {
      await raw(
        `ALTER TABLE \`${collection}\` MODIFY COLUMN \`${field}\` ${sqlType}`
      );
    }
  }

  // ── createCollection ──────────────────────────────────────────────────────────
  async function createCollection(
    collection: string,
    fields: Record<string, FieldDefinition>
  ): Promise<void> {
    if (dialect === 'mongo') {
      // Create collection explicitly (no-op if it exists via try/catch)
      try {
        await adapter.raw({ create: collection });
      } catch {
        // Already exists
      }
      return;
    }

    const idCol = dialect === 'postgres'
      ? `"_id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT`
      : '`_id` VARCHAR(36) PRIMARY KEY DEFAULT (UUID())';

    const cols: string[] = [idCol];

    for (const [name, def] of Object.entries(fields)) {
      if (name === '_id') continue;
      const sqlType     = toSqlType(def, dialect);
      const notNull     = def.required ? ' NOT NULL' : '';
      const unique      = def.unique   ? ' UNIQUE'   : '';
      const defaultPart = def.default !== undefined
        ? ` DEFAULT ${typeof def.default === 'string' ? `'${def.default}'` : def.default}`
        : '';
      cols.push(`${q(name, dialect)} ${sqlType}${defaultPart}${notNull}${unique}`);
    }

    cols.push(
      dialect === 'postgres'
        ? `"createdAt" TIMESTAMP DEFAULT NOW()`
        : '`createdAt` TIMESTAMP DEFAULT NOW()'
    );
    cols.push(
      dialect === 'postgres'
        ? `"updatedAt" TIMESTAMP DEFAULT NOW()`
        : '`updatedAt` TIMESTAMP DEFAULT NOW() ON UPDATE NOW()'
    );

    await raw(
      `CREATE TABLE IF NOT EXISTS ${q(collection, dialect)} (${cols.join(', ')})`
    );
  }

  // ── dropCollection ────────────────────────────────────────────────────────────
  async function dropCollection(collection: string): Promise<void> {
    if (dialect === 'mongo') {
      await adapter.raw({ drop: collection });
      return;
    }
    await raw(`DROP TABLE IF EXISTS ${q(collection, dialect)}`);
  }

  // ── addIndex ──────────────────────────────────────────────────────────────────
  async function addIndex(
    collection: string,
    fields: string[],
    options: IndexOptions = {}
  ): Promise<void> {
    const indexName = options.name ?? `idx_${collection}_${fields.join('_')}`;
    const unique    = options.unique ? 'UNIQUE ' : '';

    if (dialect === 'mongo') {
      const key = Object.fromEntries(fields.map((f) => [f, 1]));
      await adapter.raw({
        createIndexes: collection,
        indexes: [{ key, name: indexName, unique: options.unique ?? false }],
      });
      return;
    }

    const cols = fields.map((f) => q(f, dialect)).join(', ');
    await raw(
      `CREATE ${unique}INDEX IF NOT EXISTS ${q(indexName, dialect)} ON ${q(collection, dialect)} (${cols})`
    );
  }

  // ── dropIndex ─────────────────────────────────────────────────────────────────
  async function dropIndex(collection: string, indexName: string): Promise<void> {
    if (dialect === 'mongo') {
      await adapter.raw({ dropIndexes: collection, index: indexName });
      return;
    }

    if (dialect === 'postgres') {
      await raw(`DROP INDEX IF EXISTS ${q(indexName, dialect)}`);
    } else {
      await raw(`DROP INDEX ${q(indexName, dialect)} ON ${q(collection, dialect)}`);
    }
  }

  return {
    dialect,
    addField,
    removeField,
    renameField,
    changeFieldType,
    createCollection,
    dropCollection,
    addIndex,
    dropIndex,
    raw,
  };
}
