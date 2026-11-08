import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export type DB = PostgresJsDatabase<typeof schema>;
/** A db handle or a transaction handle. */
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0] | DB;

export function createDb(url: string): { db: DB; close: () => Promise<void> } {
  const sql = postgres(url, { max: 10, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  return { db, close: () => sql.end({ timeout: 5 }) };
}
