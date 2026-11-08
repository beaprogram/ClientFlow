import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
  type Message,
} from '@aws-sdk/client-sqs';
import pino from 'pino';
import { createDb, loadEnv } from '@clientflow/db';
import { createClaudeExtractor } from './extractors/claude.js';
import { createStubExtractor } from './extractors/stub.js';
import type { Extractor } from './extractors/types.js';
import { deliverDue, type DeliveryDeps } from './delivery.js';
import { processJob, type ProcessDeps } from './process.js';

loadEnv();
const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};

const log = pino({ name: 'worker' });
const region = process.env.AWS_REGION ?? 'us-east-1';
const endpoint = process.env.AWS_ENDPOINT_URL;
const queueUrl = env('SQS_QUEUE_URL');
const bucket = env('S3_BUCKET');

const s3 = new S3Client({
  region,
  endpoint,
  forcePathStyle: Boolean(endpoint),
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
const sqs = new SQSClient({ region, endpoint });
const { db, close } = createDb(env('DATABASE_URL'));

/**
 * WORKER_EXTRACTOR: "claude", "stub", or "auto" (default) = Claude when Anthropic
 * credentials are present in the environment, otherwise the deterministic stub.
 */
function selectExtractor(): Extractor {
  const choice = process.env.WORKER_EXTRACTOR ?? 'auto';
  const hasCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  const effort = process.env.CLAUDE_EXTRACTION_EFFORT as 'low' | 'medium' | 'high' | undefined;
  const claude = () => createClaudeExtractor({ model: process.env.CLAUDE_EXTRACTION_MODEL || undefined, effort });
  switch (choice) {
    case 'claude':
      return claude();
    case 'stub':
      return createStubExtractor();
    case 'auto':
      if (hasCredentials) return claude();
      log.warn('No ANTHROPIC_API_KEY found; using the stub extractor. Set WORKER_EXTRACTOR=claude to require Claude.');
      return createStubExtractor();
    default:
      throw new Error(`Unknown WORKER_EXTRACTOR "${choice}" (expected auto, claude or stub)`);
  }
}

const deps: ProcessDeps = {
  db,
  extractor: selectExtractor(),
  maxAttempts: 3, // matches the queue's maxReceiveCount
  // Longer than one extraction can take (SDK timeout 120s x 3 tries); the heartbeat below
  // keeps the message invisible meanwhile, so this only matters after a crash.
  staleAfterMs: 10 * 60_000,
  log,
  async getObject(key) {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return r.Body!.transformToByteArray();
  },
};

const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
const deliveryDeps: DeliveryDeps = {
  db,
  crm: {
    baseUrl: process.env.CRM_BASE_URL ?? 'http://127.0.0.1:4500',
    apiKey: process.env.CRM_API_KEY ?? 'dev-crm-key',
    timeoutMs: num('CRM_TIMEOUT_MS', 5000),
  },
  maxAttempts: num('CRM_MAX_ATTEMPTS', 6),
  retryBaseMs: num('CRM_RETRY_BASE_MS', 2000),
  leaseMs: num('CRM_TIMEOUT_MS', 5000) + 30_000,
  log,
};

let running = true;

/** Polls the CRM outbox. Runs alongside the SQS loop in the same process. */
async function deliveryLoop() {
  log.info({ crm: deliveryDeps.crm.baseUrl }, 'CRM delivery loop started');
  while (running) {
    try {
      const n = await deliverDue(deliveryDeps);
      if (n > 0) continue; // more may be due; go again right away
    } catch (err) {
      log.error({ err }, 'CRM delivery loop error');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function handle(m: Message) {
  const receiveCount = Number(m.Attributes?.ApproximateReceiveCount ?? '1');
  let body: { jobId?: unknown };
  try {
    body = JSON.parse(m.Body ?? '');
  } catch {
    body = {};
  }
  if (typeof body.jobId !== 'string') {
    log.error({ messageId: m.MessageId }, 'Malformed message; deleting');
    await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle! }));
    return;
  }
  // The queue's default visibility timeout is deliberately short, so a message handed to a poll
  // whose worker has died (e.g. during a restart) becomes visible again quickly. A live worker
  // claims 60s straight away and keeps extending it while it works (model calls can be slow).
  const extend = () =>
    sqs
      .send(new ChangeMessageVisibilityCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle!, VisibilityTimeout: 60 }))
      .catch((err) => log.warn({ err, jobId: body.jobId }, 'Visibility heartbeat failed'));
  await extend();
  const heartbeat = setInterval(extend, 30_000);
  try {
    const outcome = await processJob(deps, { jobId: body.jobId }, receiveCount);
    if (outcome === 'ack') {
      await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle! }));
    } else {
      // Back off before the next delivery instead of waiting the full visibility timeout.
      await sqs.send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: queueUrl,
          ReceiptHandle: m.ReceiptHandle!,
          VisibilityTimeout: Math.min(5 * 2 ** (receiveCount - 1), 60),
        }),
      );
    }
  } catch (err) {
    // Infrastructure error (DB down, etc.): leave the message; SQS redelivers after the visibility timeout.
    log.error({ err, jobId: body.jobId }, 'Unexpected error handling message');
  } finally {
    clearInterval(heartbeat);
  }
}

async function loop() {
  log.info({ queueUrl, extractor: deps.extractor.name }, 'Worker started');
  while (running) {
    try {
      const r = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: 5,
          WaitTimeSeconds: 20,
          MessageSystemAttributeNames: ['ApproximateReceiveCount'],
        }),
      );
      await Promise.all((r.Messages ?? []).map(handle));
    } catch (err) {
      log.error({ err }, 'Receive failed; retrying shortly');
      await new Promise((res) => setTimeout(res, 2000));
    }
  }
}

const stop = () => {
  log.info('Shutting down after current batch…');
  running = false;
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await Promise.all([loop(), deliveryLoop()]);
await close();
log.info('Worker stopped');
