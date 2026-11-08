import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';

export interface ProcessingMessage {
  jobId: string;
  documentId: string;
}

export interface Queue {
  send(msg: ProcessingMessage): Promise<void>;
}

export function createSqsQueue(opts: { queueUrl: string; region: string; endpoint?: string }): Queue {
  const sqs = new SQSClient({ region: opts.region, endpoint: opts.endpoint });
  return {
    async send(msg) {
      await sqs.send(new SendMessageCommand({ QueueUrl: opts.queueUrl, MessageBody: JSON.stringify(msg) }));
    },
  };
}
