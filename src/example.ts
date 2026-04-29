/**
 * mongoosql-core — usage examples
 * The exact same query code works on MongoDB, PostgreSQL, and MySQL.
 * Switch engines by changing the config object only.
 */

import { createConnection, Schema } from './index';

// ─── 1. Define schemas (identical for all engines) ────────────────────────────

interface IUser {
  _id?: string;
  name: string;
  email: string;
  age: number;
  role: string;
  orgId?: string;
  createdAt?: Date;
}

interface IPost {
  _id?: string;
  title: string;
  body: string;
  authorId: string;
  tags: string[];
  published: boolean;
  views: number;
}

interface IOrg {
  _id?: string;
  name: string;
  plan: string;
}

const UserSchema = new Schema<IUser>({
  name:      { type: 'string',   required: true },
  email:     { type: 'string',   required: true, unique: true },
  age:       { type: 'number',   default: 0 },
  role:      { type: 'string',   default: 'user' },
  orgId:     { type: 'objectId', ref: 'orgs' },   // → populate / JOIN
});

const PostSchema = new Schema<IPost>({
  title:     { type: 'string',  required: true },
  body:      { type: 'string',  required: true },
  authorId:  { type: 'objectId', ref: 'users' },  // → populate / JOIN
  tags:      { type: 'array',   items: 'string' },
  published: { type: 'boolean', default: false },
  views:     { type: 'number',  default: 0 },
});

const OrgSchema = new Schema<IOrg>({
  name: { type: 'string', required: true },
  plan: { type: 'string', default: 'free' },
});

// ─── 2. Connect — change ONLY this block to switch engines ───────────────────

async function getConnection() {
  // MongoDB
  return createConnection({
    engine:   'mongo',
    uri:      'mongodb://localhost:27017',
    database: 'myapp',
  });

  // PostgreSQL — same code below works unchanged
  // return createConnection({
  //   engine:   'postgres',
  //   host:     'localhost',
  //   user:     'postgres',
  //   password: 'secret',
  //   database: 'myapp',
  // });

  // MySQL — same code below works unchanged
  // return createConnection({
  //   engine:   'mysql',
  //   host:     'localhost',
  //   user:     'root',
  //   password: 'secret',
  //   database: 'myapp',
  // });
}

async function main() {
  const db = await getConnection();

  // Register models
  const User = db.model<IUser>('users', UserSchema);
  const Post = db.model<IPost>('posts', PostSchema);
  const Org  = db.model<IOrg>('orgs',  OrgSchema);

  // Sync schemas (creates tables on SQL, collections on Mongo)
  await db.syncSchemas();

  // ── Insert ─────────────────────────────────────────────────────────────────

  const org = await Org.insertOne({ name: 'Acme Corp', plan: 'pro' });

  const alice = await User.insertOne({
    name:  'Alice',
    email: 'alice@example.com',
    age:   28,
    role:  'admin',
    orgId: org._id,
  });

  const post = await Post.insertOne({
    title:     'Hello World',
    body:      'My first post',
    authorId:  alice._id!,
    tags:      ['intro', 'welcome'],
    published: true,
    views:     0,
  });

  // ── Document.save() ────────────────────────────────────────────────────────

  const draft = User.create({ name: 'Bob', email: 'bob@example.com', age: 22 });
  draft.set('role', 'editor');
  await draft.save();   // INSERT

  draft.set('age', 23);
  await draft.save();   // UPDATE

  // ── Find ───────────────────────────────────────────────────────────────────

  const admins = await User.find({ role: 'admin' });

  const youngUsers = await User
    .find({ age: { $lt: 30 }, role: { $ne: 'banned' } })
    .sort({ age: 1 })
    .limit(10)
    .skip(0)
    .select('name', 'email', 'age');

  const search = await User
    .find({ name: { $like: '%ali%' } })
    .sort({ createdAt: -1 });

  // ── findOne + findById ─────────────────────────────────────────────────────

  const user = await User.findOne({ email: 'alice@example.com' });
  const byId = await User.findById(alice._id!);

  // ── Populate (Mongo: $lookup aggregation | SQL: LEFT JOIN) ─────────────────

  // Posts with author details
  const postsWithAuthor = await Post
    .find({ published: true })
    .populate('authorId', ['name', 'email'])
    .sort({ views: -1 })
    .limit(20);

  // Users with their org
  const usersWithOrg = await User
    .find({ role: 'admin' })
    .populate('orgId');

  // Raw join for full control
  const rawJoin = await Post
    .find({})
    .join({
      from:         'users',
      localField:   'authorId',
      foreignField: '_id',
      as:           'author',
      single:       true,
      select:       ['name', 'email'],
    });

  // ── $or / $and ─────────────────────────────────────────────────────────────

  const mixed = await User.find({
    $or: [
      { role: 'admin' },
      { age: { $gte: 30 } },
    ],
  });

  // ── Update ─────────────────────────────────────────────────────────────────

  await User.updateOne(
    { email: 'alice@example.com' },
    { $set: { role: 'superadmin' } }
  );

  await Post.updateMany(
    { published: false },
    { $set: { published: true } }
  );

  // $inc — increment a field
  await Post.updateOne(
    { _id: post._id! },
    { $inc: { views: 1 } }
  );

  await User.findByIdAndUpdate(alice._id!, { $set: { age: 29 } });

  // ── Delete ─────────────────────────────────────────────────────────────────

  await User.deleteOne({ email: 'bob@example.com' });
  await Post.deleteMany({ published: false });
  await User.findByIdAndDelete(alice._id!);

  // ── Count ──────────────────────────────────────────────────────────────────

  const total    = await User.countDocuments();
  const admCount = await User.countDocuments({ role: 'admin' });

  // ── Chainable query builder ────────────────────────────────────────────────

  const q = User
    .find({ role: { $in: ['admin', 'editor'] } })
    .sort({ name: 1 })
    .limit(5);

  // Queries are lazy — nothing runs until you await or call .exec()
  const results = await q;
  const same    = await q.exec();

  await db.disconnect();
}

main().catch(console.error);
