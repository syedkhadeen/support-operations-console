import { adminUrl } from "./env";
import { Client } from "pg";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "../src/lib/db";

const admin = new Client({ connectionString: adminUrl });
await admin.connect();
const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'support_test'");
if (!rowCount) await admin.query("CREATE DATABASE support_test");
await admin.end();
await migrate(db, { migrationsFolder: "migrations" });
await pool.end();
