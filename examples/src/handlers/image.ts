import { PermanentJobError, type JobHandler } from '@jobflow/worker';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

export interface ThumbnailPayload {
  url: string;
  widths?: number[];
}

const MAX_BYTES = 20 * 1024 * 1024;

/** Downloads an image and writes WebP thumbnails at the requested widths. */
export const generateThumbnails: JobHandler<ThumbnailPayload> = async ({
  id,
  payload,
  signal,
  log,
}) => {
  let url: URL;
  try {
    url = new URL(payload.url);
  } catch {
    throw new PermanentJobError(`Not a valid URL: ${payload.url}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new PermanentJobError('Only http(s) image URLs are supported');
  }

  const res = await fetch(url, { signal });
  if (res.status === 404 || res.status === 410)
    throw new PermanentJobError(`Image not found (${res.status})`);
  if (!res.ok) throw new Error(`Image download failed with ${res.status}`);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_BYTES) throw new PermanentJobError(`Image is larger than ${MAX_BYTES} bytes`);

  const source = Buffer.from(await res.arrayBuffer());
  const outDir = join(process.env.THUMBNAIL_DIR ?? '/tmp/jobflow-thumbnails', id);
  await mkdir(outDir, { recursive: true });

  const meta = await sharp(source).metadata();
  const outputs = [];
  for (const width of payload.widths ?? [128, 512]) {
    signal.throwIfAborted();
    const file = join(outDir, `${width}.webp`);
    const info = await sharp(source)
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(file);
    outputs.push({ width: info.width, height: info.height, bytes: info.size, file });
  }

  log.info({ count: outputs.length }, 'Thumbnails written');
  return { source: { width: meta.width, height: meta.height, format: meta.format }, outputs };
};
