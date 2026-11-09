import { z } from 'zod';

/** Treats empty strings (common in hosting dashboards) as "not set". */
const optionalUrl = z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional());

const configSchema = z.object({
  DATABASE_URL: z.string().url(),
  API_PORT: z.coerce.number().default(4000),
  /** Set by hosts such as Render; takes precedence over API_PORT. */
  PORT: z.coerce.number().optional(),
  QUEUE_DRIVER: z.enum(['sqs', 'postgres']).default('sqs'),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(32),
  AWS_REGION: z.string().default('us-east-1'),
  AWS_ENDPOINT_URL: optionalUrl,
  S3_BUCKET: z.string().min(1),
  SQS_QUEUE_URL: optionalUrl,
  NODE_ENV: z.string().default('development'),
});
export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const c = configSchema.parse(env);
  if (c.QUEUE_DRIVER === 'sqs' && !c.SQS_QUEUE_URL) throw new Error('SQS_QUEUE_URL is required when QUEUE_DRIVER=sqs');
  return c;
}
