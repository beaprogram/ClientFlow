import pino from 'pino';
import { createDb, loadEnv } from '@clientflow/db';
import { startWorker } from './runtime.js';

loadEnv();
const log = pino({ name: 'worker' });
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const { db, close } = createDb(url);

const worker = startWorker({ db, log });
process.on('SIGINT', worker.stop);
process.on('SIGTERM', worker.stop);

await worker.done;
await close();
log.info('Worker stopped');
