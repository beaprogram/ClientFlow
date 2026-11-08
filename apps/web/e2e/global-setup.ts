import { SQSClient, PurgeQueueCommand } from '@aws-sdk/client-sqs';
import { createDb } from '@clientflow/db';
import { sql } from '@clientflow/db/orm';
import { runMigrations } from '../../../packages/db/src/migrate.js';
import { seedUsers } from '../../../packages/db/src/seed.js';

export default async function globalSetup() {
  const url = 'postgres://clientflow:clientflow@localhost:5433/clientflow_test';
  await runMigrations(url);
  const { db, close } = createDb(url);
  await db.execute(sql`truncate table events, review_issues, extracted_fields, processing_jobs, documents, applications, sessions, users restart identity cascade`);
  await seedUsers(db);
  await close();
  const sqs = new SQSClient({ region: 'us-east-1', endpoint: 'http://localhost:4566', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
  await sqs
    .send(new PurgeQueueCommand({ QueueUrl: 'http://sqs.us-east-1.localhost.localstack.cloud:4566/000000000000/doc-processing-e2e' }))
    .catch(() => {});
}
