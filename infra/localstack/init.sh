#!/bin/bash
set -euo pipefail
awslocal s3 mb s3://clientflow-docs
# Browser uploads go straight to S3 via presigned PUT, so the bucket needs CORS.
awslocal s3api put-bucket-cors --bucket clientflow-docs --cors-configuration '{
  "CORSRules": [{
    "AllowedOrigins": ["http://localhost:5173", "http://localhost:5174"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }]
}'
awslocal sqs create-queue --queue-name doc-processing-dlq
DLQ_ARN=$(awslocal sqs get-queue-attributes \
  --queue-url http://sqs.us-east-1.localhost.localstack.cloud:4566/000000000000/doc-processing-dlq \
  --attribute-names QueueArn --query 'Attributes.QueueArn' --output text)
awslocal sqs create-queue --queue-name doc-processing --attributes "{
  \"VisibilityTimeout\": \"60\",
  \"ReceiveMessageWaitTimeSeconds\": \"20\",
  \"RedrivePolicy\": \"{\\\"deadLetterTargetArn\\\":\\\"${DLQ_ARN}\\\",\\\"maxReceiveCount\\\":\\\"3\\\"}\"
}"
# Separate queue for Playwright runs so a running dev worker can't consume e2e jobs.
awslocal sqs create-queue --queue-name doc-processing-e2e --attributes '{"VisibilityTimeout": "60"}'
echo "ClientFlow LocalStack resources ready"
