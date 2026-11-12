import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from './config.js';

const s3 = new S3Client({});

const isUrl = (value: unknown): value is string => typeof value === 'string' && /^https?:\/\//.test(value);

// Replicate deletes API prediction outputs after an hour: the URL in the webhook is a loan, not storage.
// Output is a URL or a list of URLs for files; anything else (text, JSON) is stored as output.json.
export async function copyOutput(jobId: string, output: unknown): Promise<string[]> {
  const urls = (Array.isArray(output) ? output : [output]).filter(isUrl);
  if (!urls.length) {
    const key = `reports/${jobId}/output.json`;
    await s3.send(new PutObjectCommand({ Bucket: config.bucket(), Key: key, Body: JSON.stringify(output), ContentType: 'application/json' }));
    return [key];
  }

  return Promise.all(
    urls.map(async (url, i) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Download ${url} failed: ${res.status}`); // the queue retries
      // Deterministic key: copying the same output twice overwrites, it doesn't duplicate
      const key = `reports/${jobId}/${i}-${new URL(url).pathname.split('/').pop()}`;
      // Buffered for simplicity; for large files stream it with @aws-sdk/lib-storage's Upload
      const body = Buffer.from(await res.arrayBuffer());
      await s3.send(new PutObjectCommand({ Bucket: config.bucket(), Key: key, Body: body, ContentType: res.headers.get('content-type') ?? undefined }));
      return key;
    }),
  );
}
