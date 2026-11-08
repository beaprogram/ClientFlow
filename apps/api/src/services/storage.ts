import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface ObjectInfo {
  size: number;
  contentType: string | undefined;
}

/** Private document storage. All access goes through short-lived presigned URLs. */
export interface Storage {
  presignPut(key: string, contentType: string, size: number): Promise<string>;
  presignGet(key: string, filename: string, contentType: string): Promise<string>;
  head(key: string): Promise<ObjectInfo | null>;
  delete(key: string): Promise<void>;
}

export function createS3Storage(opts: { bucket: string; region: string; endpoint?: string }): Storage {
  const s3 = new S3Client({
    region: opts.region,
    endpoint: opts.endpoint,
    forcePathStyle: Boolean(opts.endpoint), // LocalStack
    // Otherwise the SDK signs a CRC32 of an empty body into presigned PUT URLs,
    // and the browser's real upload is rejected.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return {
    presignPut: (key, contentType, size) =>
      getSignedUrl(
        s3,
        new PutObjectCommand({ Bucket: opts.bucket, Key: key, ContentType: contentType, ContentLength: size }),
        { expiresIn: 15 * 60, signableHeaders: new Set(['content-type']) },
      ),
    presignGet: (key, filename, contentType) =>
      getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: opts.bucket,
          Key: key,
          ResponseContentType: contentType,
          ResponseContentDisposition: `inline; filename="${filename.replace(/["\\\r\n]/g, '_')}"`,
        }),
        { expiresIn: 5 * 60 },
      ),
    async head(key) {
      try {
        const r = await s3.send(new HeadObjectCommand({ Bucket: opts.bucket, Key: key }));
        return { size: r.ContentLength ?? 0, contentType: r.ContentType };
      } catch (e) {
        const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404 || (e as Error).name === 'NotFound') return null;
        throw e;
      }
    },
    async delete(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: opts.bucket, Key: key }));
    },
  };
}
