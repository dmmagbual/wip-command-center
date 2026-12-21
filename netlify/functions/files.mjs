// Signed upload/download links for work-order files in Neon Object Storage.
// The browser never holds storage keys: it sends its Neon Auth token, this function checks
// the token and that the user's profile is active, then returns short-lived links.
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const AUTH_URL = 'https://ep-divine-recipe-biq8bbij.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth';
const DATA_URL = 'https://ep-divine-recipe-biq8bbij.apirest.c-5.ap-southeast-1.aws.neon.tech/neondb/rest/v1';
const BUCKET = process.env.FILES_BUCKET || 'wo-files';
const MAX_BYTES = 25 * 1024 * 1024;                       // same 25 MB limit as before
const PATH_OK = /^(wo|crf|dar)\/[\w\-./]{1,300}$/;         // only the app's own folders

const JWKS = createRemoteJWKSet(new URL(AUTH_URL + '/.well-known/jwks.json'));
let s3;
function client() {
  if (!s3) s3 = new S3Client({
    region: process.env.NEON_S3_REGION,
    endpoint: process.env.NEON_S3_ENDPOINT,
    credentials: { accessKeyId: process.env.NEON_S3_ACCESS_KEY_ID, secretAccessKey: process.env.NEON_S3_SECRET_ACCESS_KEY },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  return s3;
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  if (!process.env.NEON_S3_SECRET_ACCESS_KEY) return json(503, { error: 'File storage is not configured yet' });

  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  let sub;
  try { ({ payload: { sub } } = await jwtVerify(token, JWKS)); } catch { return json(401, { error: 'Not signed in' }); }

  // Active check uses the caller's own token, so row-level security applies as usual.
  const pr = await fetch(`${DATA_URL}/profiles?id=eq.${encodeURIComponent(sub)}&select=is_active`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const rows = pr.ok ? await pr.json() : [];
  if (!rows[0] || rows[0].is_active !== true) return json(403, { error: 'Your account is not active' });

  let body; try { body = await req.json(); } catch { return json(400, { error: 'Bad request' }); }

  if (body.op === 'upload') {
    const { path, contentType, size } = body;
    if (!PATH_OK.test(path || '') || path.includes('..')) return json(400, { error: 'Invalid file path' });
    if (!(size > 0) || size > MAX_BYTES) return json(400, { error: 'File is larger than 25MB' });
    const type = String(contentType || 'application/octet-stream').slice(0, 100);
    const url = await getSignedUrl(client(), new PutObjectCommand({ Bucket: BUCKET, Key: path, ContentType: type }), { expiresIn: 300 });
    return json(200, { url, headers: { 'Content-Type': type } });
  }

  if (body.op === 'download') {
    const paths = [...new Set((body.paths || []).filter((p) => PATH_OK.test(p || '') && !p.includes('..')))].slice(0, 300);
    const secs = Math.min(Math.max(Number(body.expiresIn) || 3600, 60), 3600);
    const urls = {};
    await Promise.all(paths.map(async (p) => {
      urls[p] = await getSignedUrl(client(), new GetObjectCommand({ Bucket: BUCKET, Key: p }), { expiresIn: secs });
    }));
    return json(200, { urls });
  }
  return json(400, { error: 'Unknown operation' });
};

export const config = { path: '/api/files' };
