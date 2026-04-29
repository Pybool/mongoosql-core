import {
  DbAdapter,
  FilterQuery,
  UpdateQuery,
  QueryOptions,
  SchemaDefinition,
  JoinSpec,
  PopulateOption,
  UpdateResult,
  DeleteResult,
} from "./types";

export class Document<T extends Record<string, any>> {
  private _data: T & { _id?: string };
  private _model: Model<T>;
  private _isNew: boolean;

  constructor(data: Partial<T>, model: Model<T>, isNew = true) {
    this._data = data as T & { _id?: string };
    this._model = model;
    this._isNew = isNew;
  }

  get _id(): string | undefined {
    return this._data._id;
  }

  get<K extends keyof T>(key: K): T[K] {
    return this._data[key];
  }

  set<K extends keyof T>(key: K, value: T[K]): this {
    this._data[key] = value;
    return this;
  }

  toObject(): T & { _id?: string } {
    return { ...this._data };
  }

  toJSON(): T & { _id?: string } {
    return this.toObject();
  }

  async save(): Promise<this> {
    if (this._isNew) {
      this._model['_validateEnum'](this._data);
      const inserted = await this._model["_adapter"].insertOne(
        this._model["_collection"],
        this._data,
      );
      this._data = inserted as T & { _id?: string };
      this._isNew = false;
    } else {
      this._model['_validateEnum'](this._data);
      if (!this._data._id) throw new Error("Cannot save document without _id");
      await this._model["_adapter"].updateOne(
        this._model["_collection"],
        { _id: this._data._id } as FilterQuery<T>,
        { $set: this._data } as UpdateQuery<T>,
      );
    }
    return this;
  }

  async remove(): Promise<DeleteResult> {
    if (!this._data._id) throw new Error("Cannot remove document without _id");
    return this._model["_adapter"].deleteOne(this._model["_collection"], {
      _id: this._data._id,
    } as FilterQuery<T>);
  }
}

// ─── Query builder (chainable, lazy) ─────────────────────────────────────────

export class Query<T extends Record<string, any>> {
  private _filter: FilterQuery<T>;
  private _options: QueryOptions<T> = {};
  private _joins: JoinSpec[] = [];
  private _update?: UpdateQuery<T>;
  private _op:
    | "find"
    | "findOne"
    | "update"
    | "updateMany"
    | "delete"
    | "deleteMany"
    | "count";

  constructor(
    private adapter: DbAdapter,
    private collection: string,
    private schema: SchemaDefinition<T>,
    op: Query<T>["_op"],
    filter: FilterQuery<T> = {},
  ) {
    this._op = op;
    this._filter = filter;
  }

  // ── Filter ──────────────────────────────────────────────────────────────────

  where(filter: FilterQuery<T>): this {
    this._filter = { ...this._filter, ...filter };
    return this;
  }

  // ── Projection ──────────────────────────────────────────────────────────────

  select(...fields: (keyof T)[]): this {
    this._options.select = fields;
    return this;
  }

  // ── Sort / Pagination ────────────────────────────────────────────────────────

  sort(by: { [K in keyof T]?: 1 | -1 | "asc" | "desc" }): this {
    this._options.sort = by;
    return this;
  }

  limit(n: number): this {
    this._options.limit = n;
    return this;
  }

  skip(n: number): this {
    this._options.skip = n;
    return this;
  }

  // ── Populate / Join ──────────────────────────────────────────────────────────

  populate(pathOrOption: string | PopulateOption, select?: string[]): this {
    const opt: PopulateOption =
      typeof pathOrOption === "string"
        ? { path: pathOrOption, select }
        : pathOrOption;

    // Resolve the schema to find ref + whether it's a single or many
    const fieldDef = this.schema[opt.path as keyof T];
    const ref = fieldDef?.ref;
    if (!ref) {
      throw new Error(
        `Field "${String(opt.path)}" has no "ref" in schema — cannot populate`,
      );
    }

    this._joins.push({
      from: ref,
      localField: opt.path,
      foreignField: "_id",
      as: opt.path,
      single: fieldDef?.type !== "array",
      select: opt.select ?? select,
    });

    return this;
  }

  // Raw join for advanced cases
  join(spec: JoinSpec): this {
    this._joins.push(spec);
    return this;
  }

  // ── Update payload ───────────────────────────────────────────────────────────

  set(update: UpdateQuery<T>): this {
    this._update = update;
    return this;
  }

  // ── Execute ──────────────────────────────────────────────────────────────────

  async exec(): Promise<any> {
    switch (this._op) {
      case "find": {
        const rows = this._joins.length
          ? await this.adapter.join(
              this.collection,
              this._filter,
              this._joins,
              this._options,
            )
          : await this.adapter.find(
              this.collection,
              this._filter,
              this._options,
            );
        return rows;
      }

      case "findOne": {
        if (this._joins.length) {
          const rows = await this.adapter.join(
            this.collection,
            this._filter,
            this._joins,
            {
              ...this._options,
              limit: 1,
            },
          );
          return rows[0] ?? null;
        }
        return this.adapter.findOne(
          this.collection,
          this._filter,
          this._options,
        );
      }

      case "update":
        if (!this._update) throw new Error("No update payload — call .set()");
        return this.adapter.updateOne(
          this.collection,
          this._filter,
          this._update,
        );

      case "updateMany":
        if (!this._update) throw new Error("No update payload — call .set()");
        return this.adapter.updateMany(
          this.collection,
          this._filter,
          this._update,
        );

      case "delete":
        return this.adapter.deleteOne(this.collection, this._filter);

      case "deleteMany":
        return this.adapter.deleteMany(this.collection, this._filter);

      case "count":
        return this.adapter.countDocuments(this.collection, this._filter);
    }
  }

  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

// ─── Model ────────────────────────────────────────────────────────────────────

export class Model<T extends Record<string, any>> {
  private _adapter: DbAdapter;
  private _collection: string;
  private _schema: SchemaDefinition<T>;

  constructor(
    collection: string,
    schema: SchemaDefinition<T>,
    adapter: DbAdapter,
  ) {
    this._collection = collection;
    this._schema = schema;
    this._adapter = adapter;
  }

  // ── Schema sync ──────────────────────────────────────────────────────────────

  async syncSchema(): Promise<void> {
    await this._adapter.ensureCollection(this._collection, this._schema);
  }

  // ── Create ───────────────────────────────────────────────────────────────────

  create(data: Partial<T>): Document<T> {
    return new Document<T>(this._applyDefaults(data), this, true);
  }

  async insertOne(data: Partial<T>): Promise<Document<T>> {
    const withDefaults = this._applyDefaults(data);
    this._validateEnum(withDefaults);
    const raw = await this._adapter.insertOne(this._collection, withDefaults);
    return new Document<T>(raw as Partial<T>, this, false);
  }

  async insertMany(docs: Partial<T>[]): Promise<Document<T>[]> {
    return Promise.all(docs.map((d) => this.insertOne(d)));
  }

  // ── Read ─────────────────────────────────────────────────────────────────────

  find(filter: FilterQuery<T> = {}): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "find",
      filter,
    );
  }

  findOne(filter: FilterQuery<T> = {}): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "findOne",
      filter,
    );
  }

  async findById(id: string): Promise<Document<T> | null> {
    const raw = await this._adapter.findOne(this._collection, {
      _id: id,
    } as FilterQuery<T>);
    if (!raw) return null;
    return new Document<T>(raw as Partial<T>, this, false);
  }

  // ── Update ───────────────────────────────────────────────────────────────────

  updateOne(filter: FilterQuery<T>, update: UpdateQuery<T>): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "update",
      filter,
    ).set(update);
  }

  updateMany(filter: FilterQuery<T>, update: UpdateQuery<T>): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "updateMany",
      filter,
    ).set(update);
  }

  async findByIdAndUpdate(
    id: string,
    update: UpdateQuery<T>,
  ): Promise<UpdateResult> {
    return this._adapter.updateOne(
      this._collection,
      { _id: id } as FilterQuery<T>,
      update,
    );
  }

  // ── Delete ───────────────────────────────────────────────────────────────────

  deleteOne(filter: FilterQuery<T>): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "delete",
      filter,
    );
  }

  deleteMany(filter: FilterQuery<T>): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "deleteMany",
      filter,
    );
  }

  async findByIdAndDelete(id: string): Promise<DeleteResult> {
    return this._adapter.deleteOne(this._collection, {
      _id: id,
    } as FilterQuery<T>);
  }

  // ── Count ────────────────────────────────────────────────────────────────────

  countDocuments(filter: FilterQuery<T> = {}): Query<T> {
    return new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "count",
      filter,
    );
  }

  // ── Populate shorthand ────────────────────────────────────────────────────────

  populate(filter: FilterQuery<T>, ...paths: string[]): Query<T> {
    let q = new Query<T>(
      this._adapter,
      this._collection,
      this._schema,
      "find",
      filter,
    );
    for (const path of paths) q = q.populate(path);
    return q;
  }

  // ── Defaults ─────────────────────────────────────────────────────────────────

  private _applyDefaults(data: Partial<T>): Partial<T> {
    const result = { ...data };
    for (const [field, def] of Object.entries(this._schema) as [
      string,
      any,
    ][]) {
      if (
        result[field as keyof T] === undefined &&
        def?.default !== undefined
      ) {
        (result as any)[field] =
          typeof def.default === "function" ? def.default() : def.default;
      }
    }
    return result;
  }

  private _validateEnum(data: Record<string, any>): void {
    for (const [field, def] of Object.entries(this._schema)) {
      if (def?.enum && data[field] !== undefined) {
        if (!def.enum.includes(data[field])) {
          throw new Error(
            `Invalid value "${data[field]}" for field "${field}". ` +
              `Allowed values: ${def.enum.map((v) => `"${v}"`).join(", ")}`,
          );
        }
      }
    }
  }
}
