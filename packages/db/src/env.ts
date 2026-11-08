import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Loads the nearest .env walking up from cwd. Existing env vars win. */
export function loadEnv(): void {
  let dir = process.cwd();
  for (;;) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
