import {
  MongoClient, Db, Collection, ObjectId,
  Document, Filter, UpdateFilter, FindOptions,
} from 'mongodb';
import {
  DbAdapter, FilterQuery, UpdateQuery, QueryOptions,
  SchemaDefinition, UpdateResult, DeleteResult, JoinSpec, RawResult,
} from '../types';
import { toMongoFilter, toMongoUpdate } from '../utils/translator';

export class MongoAdapter implements DbAdapter {
  readonly dialect = 'mongo' as const;
  private client: MongoClient;
  private db!: Db;

  constructor(private uri: string, private dbName: string) {
    this.client = new MongoClient(uri);
  }

  async connect(): Promise<void> {
    await this.client.connect();
    this.db = this.client.db(this.dbName);
  }

  async disconnect(): Promise<void> {
    await this.client.close();
  }

  async ensureCollection(name: string, _schema: SchemaDefinition<any>): Promise<void> {
    const cols = await this.db.listCollections({ name }).toArray();
    if (!cols.length) await this.db.createCollection(name);
  }

  private col(name: string): Collection<Document> {
    return this.db.collection(name);
  }

  private normalizeId(doc: Record<string, any>): Record<string, any> {
    if (!doc) return doc;
    const { _id, ...rest } = doc;
    return { _id: _id?.toString?.() ?? _id, ...rest };
  }

  async insertOne(collection: string, doc: Record<string, any>): Promise<Record<string, any>> {
    const result = await this.col(collection).insertOne(doc);
    return { ...doc, _id: result.insertedId.toString() };
  }

  async findOne(collection: string, filter: FilterQuery<any>, options: QueryOptions = {}): Promise<Record<string, any> | null> {
    const findOpts: FindOptions = {};
    if (options.select) findOpts.projection = Object.fromEntries(options.select.map((f) => [f, 1]));
    const doc = await this.col(collection).findOne(toMongoFilter(filter) as Filter<Document>, findOpts);
    return doc ? this.normalizeId(doc as Record<string, any>) : null;
  }

  async find(collection: string, filter: FilterQuery<any>, options: QueryOptions = {}): Promise<Record<string, any>[]> {
    let cursor = this.col(collection).find(toMongoFilter(filter) as Filter<Document>);
    if (options.select) cursor = cursor.project(Object.fromEntries(options.select.map((f) => [f, 1])));
    if (options.sort) {
      const s = Object.fromEntries(Object.entries(options.sort).map(([k, v]) => [k, v === 'desc' || v === -1 ? -1 : 1]));
      cursor = cursor.sort(s as any);
    }
    if (options.skip)  cursor = cursor.skip(options.skip);
    if (options.limit) cursor = cursor.limit(options.limit);
    const docs = await cursor.toArray();
    return docs.map((d) => this.normalizeId(d as Record<string, any>));
  }

  async updateOne(collection: string, filter: FilterQuery<any>, update: UpdateQuery<any>): Promise<UpdateResult> {
    const r = await this.col(collection).updateOne(toMongoFilter(filter) as Filter<Document>, toMongoUpdate(update) as UpdateFilter<Document>);
    return { matchedCount: r.matchedCount, modifiedCount: r.modifiedCount };
  }

  async updateMany(collection: string, filter: FilterQuery<any>, update: UpdateQuery<any>): Promise<UpdateResult> {
    const r = await this.col(collection).updateMany(toMongoFilter(filter) as Filter<Document>, toMongoUpdate(update) as UpdateFilter<Document>);
    return { matchedCount: r.matchedCount, modifiedCount: r.modifiedCount };
  }

  async deleteOne(collection: string, filter: FilterQuery<any>): Promise<DeleteResult> {
    const r = await this.col(collection).deleteOne(toMongoFilter(filter) as Filter<Document>);
    return { deletedCount: r.deletedCount };
  }

  async deleteMany(collection: string, filter: FilterQuery<any>): Promise<DeleteResult> {
    const r = await this.col(collection).deleteMany(toMongoFilter(filter) as Filter<Document>);
    return { deletedCount: r.deletedCount };
  }

  async countDocuments(collection: string, filter: FilterQuery<any>): Promise<number> {
    return this.col(collection).countDocuments(toMongoFilter(filter) as Filter<Document>);
  }

  async join(collection: string, filter: FilterQuery<any>, joins: JoinSpec[], options: QueryOptions = {}): Promise<Record<string, any>[]> {
    const pipeline: Document[] = [];
    const matchFilter = toMongoFilter(filter);
    if (Object.keys(matchFilter).length) pipeline.push({ $match: matchFilter });

    for (const join of joins) {
      pipeline.push({
        $lookup: {
          from: join.from,
          localField: join.localField,
          foreignField: join.foreignField,
          as: join.as,
          ...(join.select ? { pipeline: [{ $project: Object.fromEntries(join.select.map((f) => [f, 1])) }] } : {}),
        },
      });
      if (join.single) pipeline.push({ $unwind: { path: `$${join.as}`, preserveNullAndEmptyArrays: true } });
    }

    if (options.sort) pipeline.push({ $sort: Object.fromEntries(Object.entries(options.sort).map(([k, v]) => [k, v === 'desc' || v === -1 ? -1 : 1])) });
    if (options.skip)   pipeline.push({ $skip:  options.skip });
    if (options.limit)  pipeline.push({ $limit: options.limit });
    if (options.select) pipeline.push({ $project: Object.fromEntries(options.select.map((f) => [f, 1])) });

    const docs = await this.col(collection).aggregate(pipeline).toArray();
    return docs.map((d) => this.normalizeId(d as Record<string, any>));
  }

  /**
   * Execute a raw MongoDB command document.
   * Any valid db.command() document is accepted.
   *
   * Examples:
   *   db.raw({ find: 'users', filter: { age: { $gt: 18 } }, limit: 10 })
   *   db.raw({ aggregate: 'orders', pipeline: [{ $group: { _id: '$status', n: { $sum: 1 } } }], cursor: {} })
   *   db.raw({ distinct: 'users', key: 'role', query: {} })
   *   db.raw({ count: 'users', query: { active: true } })
   */
  async raw<T = Record<string, any>>(
    command: string | Record<string, any>,
    _params?: any[]
  ): Promise<RawResult<T>> {
    if (typeof command === 'string') {
      throw new Error(
        `MongoDB raw() expects a command document (object), not a string.\n` +
        `Example: db.raw({ find: '${command}', filter: {}, limit: 100 })`
      );
    }
    const result = await this.db.command(command);
    const rows: T[] = result?.cursor?.firstBatch ?? result?.documents ?? [];
    return {
      rows,
      rowCount: rows.length,
      fields:   rows.length ? Object.keys(rows[0] as any) : [],
    };
  }
}
