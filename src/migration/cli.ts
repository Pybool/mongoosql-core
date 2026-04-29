#!/usr/bin/env node
/**
 * mongoosql CLI
 *
 * Usage:
 *   mongoosql migrate up                    Run all pending migrations
 *   mongoosql migrate up --to 003-add-index Run up to a specific migration
 *   mongoosql migrate down                  Roll back the last batch
 *   mongoosql migrate down --steps 2        Roll back 2 migrations
 *   mongoosql migrate status                Show applied / pending state
 *   mongoosql migrate generate <name>       Scaffold a new migration file
 */

import * as path from "path";
import * as fs from "fs";

// ─── Colours ─────────────────────────────────────────────────────────────────

const c = {
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};

// ─── Arg parsing ──────────────────────────────────────────────────────────────

function getArg(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function printHelp() {
  console.log(`
  ${c.bold("mongoosql")} — migration CLI

  ${c.bold("Usage:")}
    mongoosql migrate up                       Run all pending migrations
    mongoosql migrate up --to <name>           Run up to a specific migration
    mongoosql migrate down                     Roll back the last batch
    mongoosql migrate down --steps <n>         Roll back n migrations
    mongoosql migrate status                   Show migration state
    mongoosql migrate generate <name>          Scaffold a new migration file

  ${c.bold("Options:")}
    --config  <path>   Path to mongoosql config file  (default: mongoosql.config.js)
    --dir     <path>   Migrations directory          (default: ./migrations)
    --to      <name>   Run up to this migration name
    --steps   <n>      Number of migrations to roll back

  ${c.bold("Examples:")}
    mongoosql migrate generate "add status to users"
    mongoosql migrate up
    mongoosql migrate up --to 003-add-index
    mongoosql migrate down --steps 1
    mongoosql migrate status
`);
}


async function loadConfig(configPath: string): Promise<any> {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `Config file not found: ${resolved}\n` +
        `Create a mongoosql.config.js (or .ts) that exports { connection } or { createConnection }.`,
    );
  }

  // Register ts-node if config file is TypeScript
  if (resolved.endsWith(".ts")) {
    try {
      require("ts-node").register({
        transpileOnly: true,
        skipProject: true,
        compilerOptions: { module: "commonjs" },
      });
    } catch {
      throw new Error(
        "ts-node is required to load .ts config files — run: npm install -D ts-node",
      );
    }
  }

  const mod = require(resolved);
  return mod.default ?? mod;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const sub = args[1];

  if (!command || hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printHelp();
    process.exit(0);
  }

  if (command !== "migrate") {
    console.error(c.red(`Unknown command: ${command}`));
    printHelp();
    process.exit(1);
  }

  const migrationsDir = getArg(args, "--dir") ?? "migrations";

  // ── generate — no DB connection needed ──────────────────────────────────────
  if (sub === "generate") {
    const name = args
      .slice(2)
      .filter((a) => !a.startsWith("--"))
      .join(" ");
    if (!name) {
      console.error(c.red("  Error: provide a migration name"));
      console.error(
        c.dim('  Example: mongoosql migrate generate "add status to users"'),
      );
      process.exit(1);
    }

    const { generateMigration } = await import("./generate");
    const filePath = generateMigration(name, migrationsDir);
    console.log(`\n  ${c.green("✓")} Created: ${c.cyan(filePath)}\n`);
    return;
  }

  // ── Commands that need a DB connection ───────────────────────────────────────

  const configPath = getArg(args, "--config") ?? "mongoosql.config.js";

  let config: any;
  try {
    config = await loadConfig(configPath);
  } catch (err: any) {
    console.error(`\n  ${c.red("✗")} ${err.message}\n`);
    process.exit(1);
  }

  // Config file must export: { connection } (already connected) or { createConnection }
  let db: any;
  if (config.connection) {
    db = config.connection;
  } else if (typeof config.createConnection === "function") {
    db = await config.createConnection();
  } else {
    console.error(
      c.red(
        "\n  mongoosql.config.js must export { connection } or { createConnection }\n",
      ),
    );
    process.exit(1);
  }

  const { MigrationRunner } = await import("./runner");
  const runner = new MigrationRunner(db["adapter"] ?? db, {
    migrationsDir,
    trackingCollection: getArg(args, "--tracking") ?? "_migrations",
    lockfilePath: getArg(args, "--lockfile") ?? ".mongoosql-migrations.json",
  });

  try {
    if (sub === "up") {
      await runner.up({ to: getArg(args, "--to") });
    } else if (sub === "down") {
      const steps = getArg(args, "--steps");
      await runner.down({ steps: steps ? parseInt(steps, 10) : undefined });
    } else if (sub === "status") {
      await runner.status();
    } else {
      console.error(c.red(`  Unknown migrate subcommand: ${sub}`));
      printHelp();
      process.exit(1);
    }
  } catch {
    process.exit(1);
  } finally {
    if (typeof db.disconnect === "function") await db.disconnect();
  }
}

main();
