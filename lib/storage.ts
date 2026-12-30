import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

/**
 * Object storage for document bytes (RustFS / any S3-compatible store).
 *
 * Env:
 *   S3_ENDPOINT            e.g. http://10.0.0.50:5800
 *   S3_BUCKET              e.g. robrag
 *   S3_ACCESS_KEY_ID
 *   S3_SECRET_ACCESS_KEY
 *   S3_REGION              default us-east-1
 *   S3_FORCE_PATH_STYLE    default true (needed for RustFS/MinIO)
 *
 * The bucket is not public and lives on the LAN, so the browser never talks to
 * it directly: files are streamed through authenticated API routes.
 *
 * Key layout:
 *   originals/<sha[0:2]>/<sha>.<ext>   original upload (content-addressed)
 *   pages/<documentId>/<n>.jpg         rendered page images
 *   thumbs/<documentId>.jpg            thumbnail
 */

let client: S3Client | null = null;

export function isStorageConfigured(): boolean {
  return Boolean(
    process.env.S3_ENDPOINT &&
      process.env.S3_BUCKET &&
      process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY,
  );
}

function bucket(): string {
  const name = process.env.S3_BUCKET;
  if (!name) throw new Error("S3_BUCKET is not set");
  return name;
}

function s3(): S3Client {
  if (!isStorageConfigured()) {
    throw new Error(
      "Object storage is not configured (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)",
    );
  }
  if (!client) {
    client = new S3Client({
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION || "us-east-1",
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID as string,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY as string,
      },
    });
  }
  return client;
}

export const storageKeys = {
  original: (sha256: string, ext: string) =>
    `originals/${sha256.slice(0, 2)}/${sha256}${ext ? `.${ext.replace(/^\./, "")}` : ""}`,
  page: (documentId: string, pageNumber: number) =>
    `pages/${documentId}/${pageNumber}.jpg`,
  pagesPrefix: (documentId: string) => `pages/${documentId}/`,
  thumbnail: (documentId: string) => `thumbs/${documentId}.jpg`,
};

export async function checkStorage(): Promise<void> {
  await s3().send(new HeadBucketCommand({ Bucket: bucket() }));
}

export async function putObject(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await s3().send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentLength: body.length,
    }),
  );
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const res = await s3().send(
    new GetObjectCommand({ Bucket: bucket(), Key: key }),
  );
  if (!res.Body) throw new Error(`Empty object: ${key}`);
  return Buffer.from(await res.Body.transformToByteArray());
}

/**
 * Stream an object, optionally a byte range (for PDF viewers and video-style
 * seeking). Returns a web ReadableStream for use in a Response.
 */
export async function getObjectStream(
  key: string,
  range?: string,
): Promise<{
  body: ReadableStream;
  contentType?: string;
  contentLength?: number;
  contentRange?: string;
}> {
  const res = await s3().send(
    new GetObjectCommand({ Bucket: bucket(), Key: key, Range: range }),
  );
  if (!res.Body) throw new Error(`Empty object: ${key}`);
  return {
    body: res.Body.transformToWebStream(),
    contentType: res.ContentType,
    contentLength: res.ContentLength,
    contentRange: res.ContentRange,
  };
}

export async function deleteObjects(keys: string[]): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 1000) {
    const batch = unique.slice(i, i + 1000);
    await s3().send(
      new DeleteObjectsCommand({
        Bucket: bucket(),
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  }
}

export async function deletePrefix(prefix: string): Promise<void> {
  let token: string | undefined;
  do {
    const res = await s3().send(
      new ListObjectsV2Command({
        Bucket: bucket(),
        Prefix: prefix,
        ContinuationToken: token,
      }),
    );
    const keys = (res.Contents || [])
      .map((o) => o.Key)
      .filter((k): k is string => Boolean(k));
    if (keys.length > 0) await deleteObjects(keys);
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
}
