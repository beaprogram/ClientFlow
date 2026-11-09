/**
 * Configures CORS on the document bucket so browsers can upload with presigned PUTs
 * and the review screen can display documents. Works with AWS S3, Backblaze B2 and LocalStack.
 *
 *   AWS_ENDPOINT_URL=… AWS_REGION=… AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… S3_BUCKET=… \
 *     npm run bucket:cors -- https://clientflow.onrender.com [http://localhost:5173 …]
 */
import { GetBucketCorsCommand, PutBucketCorsCommand, S3Client } from '@aws-sdk/client-s3';
import { loadEnv } from '../packages/db/src/env.js';

loadEnv(); // variables already set in the shell take precedence

const origins = process.argv.slice(2);
if (!origins.length || origins.some((o) => !/^https?:\/\/[^/]+$/.test(o))) {
  console.error('Usage: npm run bucket:cors -- <origin> [origin…]   (e.g. https://clientflow.onrender.com, no trailing slash)');
  process.exit(1);
}
const bucket = process.env.S3_BUCKET;
if (!bucket) throw new Error('S3_BUCKET is not set');
const endpoint = process.env.AWS_ENDPOINT_URL || undefined;
const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-1', endpoint, forcePathStyle: Boolean(endpoint) });

await s3.send(
  new PutBucketCorsCommand({
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [
        { AllowedOrigins: origins, AllowedMethods: ['PUT', 'GET', 'HEAD'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 },
      ],
    },
  }),
);
const current = await s3.send(new GetBucketCorsCommand({ Bucket: bucket }));
console.log(`CORS on ${bucket}:`, JSON.stringify(current.CORSRules, null, 2));
