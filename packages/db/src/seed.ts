import { pathToFileURL } from 'node:url';
import { hash } from '@node-rs/argon2';
import { createDb, type DB } from './client.js';
import { loadEnv } from './env.js';
import { users } from './schema.js';

export const DEMO_PASSWORD = 'demo-password';

/** Fictional demo users. All data in this project is synthetic. */
export const SEED_USERS = [
  { email: 'ops@clientflow.test', name: 'Olivia Ortiz', role: 'ops' as const },
  { email: 'maya@clientflow.test', name: 'Maya Chen', role: 'client' as const },
  { email: 'sam@clientflow.test', name: 'Sam Rivera', role: 'client' as const },
];

export async function seedUsers(db: DB): Promise<void> {
  const passwordHash = await hash(DEMO_PASSWORD);
  for (const u of SEED_USERS) {
    await db
      .insert(users)
      .values({ ...u, passwordHash })
      .onConflictDoUpdate({ target: users.email, set: { name: u.name, role: u.role, passwordHash } });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnv();
  const { db, close } = createDb(process.env.DATABASE_URL!);
  await seedUsers(db);
  await close();
  console.log(`Seeded users (password: ${DEMO_PASSWORD}):`);
  for (const u of SEED_USERS) console.log(`  ${u.role.padEnd(6)} ${u.email}`);
}
