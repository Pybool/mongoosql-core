import { FilterQuery, UpdateQuery } from '../types';

export function toMongoFilter(filter: FilterQuery<any>): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, val] of Object.entries(filter)) {
    if (key === '$or' || key === '$and') {
      result[key] = (val as any[]).map(toMongoFilter);
      continue;
    }
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      const ops: Record<string, any> = {};
      for (const [op, opVal] of Object.entries(val as Record<string, any>)) {
        if (op === '$like') {
          const pattern = (opVal as string).replace(/%/g, '.*').replace(/_/g, '.');
          ops['$regex'] = new RegExp(pattern, 'i');
        } else {
          ops[op] = opVal;
        }
      }
      result[key] = ops;
    } else {
      result[key] = val;
    }
  }
  return result;
}

export function toMongoUpdate(update: UpdateQuery<any>): Record<string, any> {
  const keys = Object.keys(update);
  if (keys.some((k) => k.startsWith('$'))) return update as Record<string, any>;
  return { $set: update };
}

interface SqlClause { sql: string; params: any[]; }

export function toSqlWhere(
  filter: FilterQuery<any>,
  dialect: 'postgres' | 'mysql',
  paramOffset = 0,
  tableAlias?: string
): SqlClause {
  const parts: string[] = [];
  const params: any[]   = [];
  const ph  = (i: number) => dialect === 'postgres' ? `$${i}` : '?';
  const col = (f: string) => {
    const q = dialect === 'postgres' ? `"${f}"` : `\`${f}\``;
    return tableAlias ? `${tableAlias}.${q}` : q;
  };

  const processField = (field: string, val: any) => {
    if (field === '$or' || field === '$and') {
      const logic = field === '$or' ? ' OR ' : ' AND ';
      const subs = (val as any[]).map((sub) => {
        const { sql, params: sp } = toSqlWhere(sub, dialect, paramOffset + params.length, tableAlias);
        params.push(...sp);
        return `(${sql})`;
      });
      parts.push(`(${subs.join(logic)})`);
      return;
    }
    if (val === null || val === undefined) { parts.push(`${col(field)} IS NULL`); return; }
    if (typeof val !== 'object' || Array.isArray(val)) {
      params.push(val);
      parts.push(`${col(field)} = ${ph(paramOffset + params.length)}`);
      return;
    }
    for (const [op, opVal] of Object.entries(val as Record<string, any>)) {
      switch (op) {
        case '$eq':   params.push(opVal); parts.push(`${col(field)} = ${ph(paramOffset + params.length)}`); break;
        case '$ne':   params.push(opVal); parts.push(`${col(field)} != ${ph(paramOffset + params.length)}`); break;
        case '$gt':   params.push(opVal); parts.push(`${col(field)} > ${ph(paramOffset + params.length)}`); break;
        case '$gte':  params.push(opVal); parts.push(`${col(field)} >= ${ph(paramOffset + params.length)}`); break;
        case '$lt':   params.push(opVal); parts.push(`${col(field)} < ${ph(paramOffset + params.length)}`); break;
        case '$lte':  params.push(opVal); parts.push(`${col(field)} <= ${ph(paramOffset + params.length)}`); break;
        case '$in': {
          const phs = (opVal as any[]).map((_, j) => ph(paramOffset + params.length + j + 1));
          params.push(...(opVal as any[]));
          parts.push(`${col(field)} IN (${phs.join(', ')})`);
          break;
        }
        case '$nin': {
          const phs = (opVal as any[]).map((_, j) => ph(paramOffset + params.length + j + 1));
          params.push(...(opVal as any[]));
          parts.push(`${col(field)} NOT IN (${phs.join(', ')})`);
          break;
        }
        case '$like':   params.push(opVal); parts.push(`${col(field)} LIKE ${ph(paramOffset + params.length)}`); break;
        case '$exists': parts.push(opVal ? `${col(field)} IS NOT NULL` : `${col(field)} IS NULL`); break;
      }
    }
  };

  for (const [field, val] of Object.entries(filter)) processField(field, val);
  return { sql: parts.length ? parts.join(' AND ') : '1=1', params };
}

export function toSqlSet(update: UpdateQuery<any>, dialect: 'postgres' | 'mysql', paramOffset = 0): SqlClause {
  const parts: string[] = [];
  const params: any[]   = [];
  const ph  = (i: number) => dialect === 'postgres' ? `$${i}` : '?';
  const col = (f: string) => dialect === 'postgres' ? `"${f}"` : `\`${f}\``;

  const applyFields = (fields: Record<string, any>) => {
    for (const [f, val] of Object.entries(fields)) {
      params.push(val);
      parts.push(`${col(f)} = ${ph(paramOffset + params.length)}`);
    }
  };

  const keys = Object.keys(update);
  if (!keys.some((k) => k.startsWith('$'))) {
    applyFields(update as Record<string, any>);
  } else {
    const u = update as Record<string, any>;
    if (u.$set)   applyFields(u.$set);
    if (u.$inc) {
      for (const [f, val] of Object.entries(u.$inc)) {
        params.push(val);
        parts.push(`${col(f)} = ${col(f)} + ${ph(paramOffset + params.length)}`);
      }
    }
    if (u.$unset) for (const f of Object.keys(u.$unset)) parts.push(`${col(f)} = NULL`);
  }
  return { sql: parts.join(', '), params };
}

export function toSqlOrderLimit(
  options: { sort?: Record<string, any>; limit?: number; skip?: number } = {},
  dialect: 'postgres' | 'mysql',
  paramOffset = 0
): SqlClause {
  const parts: string[] = [];
  const params: any[]   = [];
  const ph = (i: number) => dialect === 'postgres' ? `$${i}` : '?';

  if (options.sort) {
    const cols = Object.entries(options.sort).map(([c, dir]) => {
      const d = dir === -1 || dir === 'desc' ? 'DESC' : 'ASC';
      return dialect === 'postgres' ? `"${c}" ${d}` : `\`${c}\` ${d}`;
    });
    if (cols.length) parts.push(`ORDER BY ${cols.join(', ')}`);
  }
  if (options.limit !== undefined) { params.push(options.limit); parts.push(`LIMIT ${ph(paramOffset + params.length)}`); }
  if (options.skip  !== undefined) { params.push(options.skip);  parts.push(`OFFSET ${ph(paramOffset + params.length)}`); }

  return { sql: parts.join(' '), params };
}
