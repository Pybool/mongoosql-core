// ─── Field Types ──────────────────────────────────────────────────────────────

export type FieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'objectId'
  | 'array'
  | 'object';

export interface FieldDefinition {
  type: FieldType;
  required?: boolean;
  unique?: boolean;
  default?: any;
  ref?: string;        // for populate/joins — name of the referenced model
  items?: FieldType;   // for array fields
  enum?: any[];
}

export type SchemaDefinition<T> = {
  [K in keyof T]?: FieldDefinition;
};

// ─── Query Filter (Mongoose-style) ────────────────────────────────────────────

export type FilterOperators<T> = {
  $eq?: T;
  $ne?: T;
  $gt?: T;
  $gte?: T;
  $lt?: T;
  $lte?: T;
  $in?: T[];
  $nin?: T[];
  $like?: string;      // SQL LIKE / MongoDB $regex
  $exists?: boolean;
  $or?: FilterQuery<any>[];
  $and?: FilterQuery<any>[];
};

export type FilterQuery<T> = {
  [K in keyof T]?: T[K] | FilterOperators<T[K]>;
} & {
  $or?: FilterQuery<T>[];
  $and?: FilterQuery<T>[];
};

// ─── Query Options ─────────────────────────────────────────────────────────────

export interface PopulateOption {
  path: string;                  // field to populate
  select?: string[];             // fields to return from related doc
  populate?: PopulateOption[];   // nested populate
}

export interface QueryOptions<T = any> {
  sort?: { [K in keyof T]?: 1 | -1 | 'asc' | 'desc' };
  limit?: number;
  skip?: number;
  select?: (keyof T)[];
  populate?: (string | PopulateOption)[];
}

// ─── Update ───────────────────────────────────────────────────────────────────

export type UpdateQuery<T> = {
  $set?: Partial<T>;
  $unset?: { [K in keyof T]?: 1 };
  $inc?: { [K in keyof T]?: number };
  $push?: { [K in keyof T]?: any };
  $pull?: { [K in keyof T]?: any };
} | Partial<T>;

// ─── Results ──────────────────────────────────────────────────────────────────

export interface UpdateResult {
  matchedCount: number;
  modifiedCount: number;
}

export interface DeleteResult {
  deletedCount: number;
}

// ─── Adapter Interface ────────────────────────────────────────────────────────
// Every DB driver implements this — Model never touches raw DB calls.

export interface DbAdapter {
  readonly dialect: 'mongo' | 'postgres' | 'mysql';

  connect(): Promise<void>;
  disconnect(): Promise<void>;

  // Schema management
  ensureCollection(name: string, schema: SchemaDefinition<any>): Promise<void>;

  // CRUD
  insertOne(collection: string, doc: Record<string, any>): Promise<Record<string, any>>;
  findOne(
    collection: string,
    filter: FilterQuery<any>,
    options?: QueryOptions
  ): Promise<Record<string, any> | null>;
  find(
    collection: string,
    filter: FilterQuery<any>,
    options?: QueryOptions
  ): Promise<Record<string, any>[]>;
  updateOne(
    collection: string,
    filter: FilterQuery<any>,
    update: UpdateQuery<any>
  ): Promise<UpdateResult>;
  updateMany(
    collection: string,
    filter: FilterQuery<any>,
    update: UpdateQuery<any>
  ): Promise<UpdateResult>;
  deleteOne(collection: string, filter: FilterQuery<any>): Promise<DeleteResult>;
  deleteMany(collection: string, filter: FilterQuery<any>): Promise<DeleteResult>;
  countDocuments(collection: string, filter: FilterQuery<any>): Promise<number>;

  // Raw query
  raw<T = Record<string, any>>(query: string | Record<string, any>, params?: any[]): Promise<RawResult<T>>;

  // Relations
  join(
    collection: string,
    filter: FilterQuery<any>,
    joins: JoinSpec[],
    options?: QueryOptions
  ): Promise<Record<string, any>[]>;
}

export interface JoinSpec {
  from: string;          // foreign collection/table
  localField: string;    // field on the main collection
  foreignField: string;  // field on the foreign collection (usually _id / id)
  as: string;            // output field name
  single?: boolean;      // true = belongsTo (one result), false = hasMany (array)
  select?: string[];
}

// ─── Connection Config ────────────────────────────────────────────────────────

export type DbEngine = 'mongo' | 'postgres' | 'mysql';

export interface MongoConfig {
  engine: 'mongo';
  uri: string;
  database: string;
}

export interface SqlConfig {
  engine: 'postgres' | 'mysql';
  host: string;
  port?: number;
  user: string;
  password: string;
  database: string;
  ssl?: boolean;
}

export type DbConfig = MongoConfig | SqlConfig;

// ─── Raw query result ─────────────────────────────────────────────────────────

export interface RawResult<T = Record<string, any>> {
  rows: T[];           // rows returned (SELECT) or [] for mutations
  rowCount: number;    // rows affected / returned
  fields?: string[];   // column names when available
}
