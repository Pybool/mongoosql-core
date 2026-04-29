import * as fs   from 'fs';
import * as path from 'path';

const TEMPLATE = `import { MigrationContext } from 'mongoosql-core';

export const description = '__DESCRIPTION__';

export async function up(ctx: MigrationContext): Promise<void> {
  // ── Apply changes ────────────────────────────────────────────────────────────

  // Add a field
  // await ctx.addField('users', 'status', { type: 'string', default: 'active' });

  // Remove a field
  // await ctx.removeField('users', 'legacyField');

  // Rename a field
  // await ctx.renameField('users', 'oldName', 'newName');

  // Create a new collection / table
  // await ctx.createCollection('subscriptions', {
  //   userId:    { type: 'objectId', required: true, ref: 'users' },
  //   plan:      { type: 'string',   required: true },
  //   expiresAt: { type: 'date' },
  // });

  // Add an index
  // await ctx.addIndex('users', ['email'], { unique: true });
  // await ctx.addIndex('posts', ['authorId', 'createdAt']);

  // Raw escape hatch (SQL)
  // await ctx.raw('ALTER TABLE "orders" ADD COLUMN "shippedAt" TIMESTAMP');

  // Raw escape hatch (MongoDB)
  // await ctx.raw({ update: 'users', updates: [{ q: {}, u: { $set: { verified: false } }, multi: true }] });
}

export async function down(ctx: MigrationContext): Promise<void> {
  // ── Revert changes (exact inverse of up) ─────────────────────────────────────

  // await ctx.removeField('users', 'status');
  // await ctx.dropCollection('subscriptions');
  // await ctx.dropIndex('users', 'idx_users_email');
}
`;

export function generateMigration(
  name: string,
  migrationsDir = 'migrations'
): string {
  if (!fs.existsSync(migrationsDir)) {
    fs.mkdirSync(migrationsDir, { recursive: true });
  }

  // Build a zero-padded sequence number based on existing files
  const existing = fs
    .readdirSync(migrationsDir)
    .filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith('.d.ts'));

  const next    = String(existing.length + 1).padStart(3, '0');
  const slug    = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  const filename = `${next}-${slug}.ts`;
  const fullPath = path.join(migrationsDir, filename);

  const content = TEMPLATE.replace('__DESCRIPTION__', name);
  fs.writeFileSync(fullPath, content);

  return fullPath;
}
