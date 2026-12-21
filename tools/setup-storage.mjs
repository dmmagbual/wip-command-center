// One-time file-storage setup, run on the owner's PC:
//   1. reads the branch's storage endpoint from the Neon API (using the Neon CLI sign-in),
//   2. creates a storage-only credential (read + write) with the Neon CLI,
//   3. allows uploads/downloads to the bucket from the app's web address (bucket CORS),
//   4. stores the credential in Netlify's settings for the /api/files function.
// The secret stays in memory: it is never printed or written to a file.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { S3Client, PutBucketCorsCommand, GetBucketCorsCommand } from '@aws-sdk/client-s3';

const PROJECT = 'nameless-fog-15478979';
const BRANCH = 'br-rapid-field-bi4ofggr';
const BUCKET = 'wo-files';
const ORIGINS = ['https://akaliko-wip.netlify.app'];
const win = process.platform === 'win32';
const npx = (args, opts = {}) => execFileSync(win ? 'npx.cmd' : 'npx', ['-y', ...args], { encoding: 'utf8', shell: win, stdio: ['ignore', 'pipe', 'pipe'], ...opts });

// 1. Storage endpoint
const credFile = [path.join(os.homedir(), '.config', 'neonctl', 'credentials.json'),
                  path.join(process.env.APPDATA || '', 'neonctl', 'credentials.json')].find((f) => f && fs.existsSync(f));
if (!credFile) throw new Error('Neon CLI is not signed in (run: npx neonctl auth)');
const apiToken = JSON.parse(fs.readFileSync(credFile, 'utf8')).access_token;
const st = await fetch(`https://console.neon.tech/api/v2/projects/${PROJECT}/branches/${BRANCH}/storage`, { headers: { Authorization: `Bearer ${apiToken}`, Accept: 'application/json' } });
if (!st.ok) throw new Error('Could not read storage settings: HTTP ' + st.status);
const info = await st.json();
const s = info.storage || info;
const endpoint = s.s3_endpoint, region = s.region;
console.log('Storage endpoint:', endpoint, '| region:', region);

// 2. Credential (secret kept in memory only)
const raw = npx(['neonctl@latest', 'credentials', 'create', '--project-id', PROJECT, '--branch', BRANCH,
                 '--name', 'netlify-files-function', '--scope', 'storage:read', '--scope', 'storage:write', '--output', 'json']);
const c = JSON.parse(raw.slice(raw.indexOf('{')));
const cred = c.credential || c;
const keyId = cred.token_id || cred.access_key_id;
const secret = cred.s3_secret_access_key || cred.secret_access_key;
if (!keyId || !secret) throw new Error('Credential response did not contain the expected fields: ' + Object.keys(cred).join(','));
console.log('Credential created:', keyId.slice(0, 13) + '…');

// 3. Bucket CORS for the app's address
const s3 = new S3Client({ region, endpoint, credentials: { accessKeyId: keyId, secretAccessKey: secret }, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED' });
await s3.send(new PutBucketCorsCommand({ Bucket: BUCKET, CORSConfiguration: { CORSRules: [{
  AllowedOrigins: ORIGINS, AllowedMethods: ['GET', 'PUT', 'HEAD'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }] } }));
const cors = await s3.send(new GetBucketCorsCommand({ Bucket: BUCKET }));
console.log('Bucket CORS origins:', cors.CORSRules.map((r) => r.AllowedOrigins.join(',')).join(' | '));

// 4. Netlify settings (functions only)
const set = (k, v, secretFlag) => npx(['netlify-cli@latest', 'env:set', k, v, '--context', 'all', '--scope', 'functions', ...(secretFlag ? ['--secret'] : []), '--force']);
set('NEON_S3_ENDPOINT', endpoint);
set('NEON_S3_REGION', region);
set('NEON_S3_ACCESS_KEY_ID', keyId);
set('NEON_S3_SECRET_ACCESS_KEY', secret, true);
console.log('Netlify settings saved: NEON_S3_ENDPOINT, NEON_S3_REGION, NEON_S3_ACCESS_KEY_ID, NEON_S3_SECRET_ACCESS_KEY (secret)');
