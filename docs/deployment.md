# Deploying for free

ClientFlow can run entirely on free plans. You don't need a credit card for any of the three services below. Plans change, so check each provider's current terms before relying on them.

| Piece | Service (free plan) | Notes |
|---|---|---|
| App: API + web + worker + mock CRM | **Render** web service | One process (`npm run start:prod`). Sleeps after 15 min without traffic; the first visit after that takes about a minute. 750 instance-hours a month. |
| Database | **Neon** Postgres | Permanent free plan, roughly 0.5–1 GB. Compute suspends when idle. |
| Document storage | **Backblaze B2** (S3-compatible) | 10 GB free. Private bucket, presigned uploads and downloads, CORS. |
| Queue | Postgres (`QUEUE_DRIVER=postgres`) | Replaces SQS. Same receive, retry and backoff behavior, claimed with `SKIP LOCKED`. |
| Extraction | Stub | Claude needs a paid API key; leave `ANTHROPIC_API_KEY` unset to stay free. |

What changes compared with the AWS design:
- **One process instead of four.** `apps/api/src/serve-all.ts` starts the API, serves the built frontend from the same origin, runs the worker loops, and runs the mock CRM on an internal port.
- **The mock CRM** is reachable publicly only under `/mock-crm`, which requires its API key, or its admin token for `/__admin`.
- **The code paths are otherwise the same.** S3 calls go to B2 through the same SDK, and the Postgres queue driver is tested alongside SQS.

## 1. Push the repository to GitHub

```bash
gh repo create beaprogram/clientflow --public --source . --remote origin --push
```

## 2. Create the database (Neon)

1. Sign up at https://neon.tech and create a project (any region close to Render's `oregon`, for example AWS us-west-2).
2. Copy the **direct** connection string, not the pooled one. The app uses prepared statements and advisory locks, which the transaction pooler doesn't support. It looks like:
   `postgresql://USER:PASSWORD@ep-xxxx.us-west-2.aws.neon.tech/neondb?sslmode=require`

Migrations and the demo accounts are applied automatically every time the app starts.

## 3. Create the bucket (Backblaze B2)

1. Sign up at https://www.backblaze.com/sign-up/cloud-storage.
2. Create a **Private** bucket, for example `clientflow-docs-<something-unique>`. Note its **Endpoint**, for example `s3.us-west-004.backblazeb2.com`; the region is `us-west-004`.
3. Under **Application Keys**, create a key with **Read and Write** access to that bucket. Note the `keyID` and `applicationKey`; the key is shown only once.
4. CORS is set in step 5, once you know the app's URL.

## 4. Deploy (Render)

1. Sign up at https://render.com with GitHub.
2. **New → Blueprint**, then pick the `clientflow` repository. Render reads `render.yaml`.
3. Fill in the secret values:

| Variable | Value |
|---|---|
| `DATABASE_URL` | the Neon direct connection string |
| `AWS_ENDPOINT_URL` | `https://s3.<region>.backblazeb2.com` |
| `AWS_REGION` | `<region>`, for example `us-west-004` |
| `AWS_ACCESS_KEY_ID` | B2 `keyID` |
| `AWS_SECRET_ACCESS_KEY` | B2 `applicationKey` |
| `S3_BUCKET` | the bucket name |
| `ANTHROPIC_API_KEY` | leave empty, to stay free |

`SESSION_SECRET`, `CRM_API_KEY` and `MOCK_CRM_ADMIN_TOKEN` are generated automatically.

4. Apply. The first build takes a few minutes. Your URL will look like `https://clientflow-xxxx.onrender.com`.

## 5. Allow the browser to reach the bucket (CORS)

From your machine, with the B2 key:

```bash
AWS_ENDPOINT_URL=https://s3.us-west-004.backblazeb2.com AWS_REGION=us-west-004 \
AWS_ACCESS_KEY_ID=<keyID> AWS_SECRET_ACCESS_KEY=<applicationKey> S3_BUCKET=<bucket> \
  npm run bucket:cors -- https://clientflow-xxxx.onrender.com
```

## 6. Load the demo data (optional)

The `MOCK_CRM_ADMIN_TOKEN` value is in Render, under the service's **Environment** tab.

```bash
DEMO_API_URL=https://clientflow-xxxx.onrender.com/api \
DEMO_CRM_URL=https://clientflow-xxxx.onrender.com/mock-crm \
DEMO_CRM_ADMIN_TOKEN=<MOCK_CRM_ADMIN_TOKEN> \
DATABASE_URL='<neon direct url>' \
  npm run demo:seed -- --reset --allow-remote-reset
```

Wake the app first by opening its URL, because the free instance sleeps.

## Things to know about the free setup

- **Cold starts.** After 15 minutes without traffic, the first request takes about a minute. Background work pauses while the app sleeps and resumes when it wakes. Jobs and deliveries are stored in Postgres, so nothing is lost.
- **Public demo credentials.** Anyone with the URL can sign in with the published demo accounts and upload files, up to 10 MB each. Run the demo seed with `--reset` to restore a clean state. Don't put real personal data in this deployment.
- **Limits.** If B2's 10 GB or Neon's storage fills up, uploads or writes fail; nothing is billed. Render suspends free services that exceed bandwidth when no payment method is on file.
- **Moving to AWS later.** Set `QUEUE_DRIVER=sqs` with `SQS_QUEUE_URL`, point `AWS_*` at S3, and run the API, worker and mock CRM as separate services. The architecture docs describe that layout.
