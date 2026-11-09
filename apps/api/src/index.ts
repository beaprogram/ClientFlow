import { createDb, loadEnv } from '@clientflow/db';
import { loadConfig } from './config.js';
import { buildServer } from './server.js';
import { sweepUnsentJobs } from './services/processing.js';
import { createPgQueue, createSqsQueue } from './services/queue.js';
import { createS3Storage } from './services/storage.js';

loadEnv();
const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);
const storage = createS3Storage({ bucket: config.S3_BUCKET, region: config.AWS_REGION, endpoint: config.AWS_ENDPOINT_URL });
const queue =
  config.QUEUE_DRIVER === 'postgres'
    ? createPgQueue()
    : createSqsQueue({ queueUrl: config.SQS_QUEUE_URL!, region: config.AWS_REGION, endpoint: config.AWS_ENDPOINT_URL });

const app = await buildServer(
  { db, storage, queue, secureCookies: config.NODE_ENV === 'production' },
  { logger: { level: 'info' } },
);

const sweeper = setInterval(() => {
  sweepUnsentJobs(db, queue)
    .then((n) => n && app.log.info({ resent: n }, 'Re-sent unsent processing jobs'))
    .catch((err) => app.log.error({ err }, 'Sweeper failed'));
}, 30_000);

const shutdown = async () => {
  clearInterval(sweeper);
  await app.close();
  await close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.API_PORT, host: '127.0.0.1' });
