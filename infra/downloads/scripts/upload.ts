/**
 * Uploads a published release to R2. The Downloads workflow's "Upload to the downloads site" step
 * runs it. Usage:
 *
 *   npx tsx infra/downloads/scripts/upload.ts --version 0.9.0-alpha.7 --channel alpha --dir dist \
 *     [--notes-file notes.md] [--date 2026-11-07T10:00:00Z]
 *
 * It talks to R2 through its S3 API with the AWS CLI. Credentials come from the environment
 * only and are never printed: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and
 * R2_BUCKET (default `strukt`).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { publishRelease, type LocalFile, type Store } from './publish.ts';

type Run = (args: string[]) => Promise<string>;

/** The bucket through `aws s3` / `aws s3api` against R2's endpoint. */
export function awsStore(bucket: string, run: Run): Store {
  const tmp = mkdtempSync(path.join(tmpdir(), 'strukt-r2-'));
  return {
    async list(prefix) {
      const out = await run([
        's3api',
        'list-objects-v2',
        '--bucket',
        bucket,
        '--prefix',
        prefix,
        '--output',
        'json',
      ]);
      if (!out.trim()) return [];
      const parsed = JSON.parse(out) as { Contents?: { Key: string; Size: number }[] };
      return (parsed.Contents ?? []).map((c) => ({ key: c.Key, size: Number(c.Size) }));
    },
    async getText(key) {
      const file = path.join(tmp, 'get.json');
      try {
        await run(['s3api', 'get-object', '--bucket', bucket, '--key', key, file]);
      } catch (error) {
        if (/NoSuchKey|Not Found|404/.test(String(error))) return null;
        throw error;
      }
      return readFileSync(file, 'utf8');
    },
    async putFile(key, file, contentType, cacheControl) {
      await run([
        's3',
        'cp',
        file,
        `s3://${bucket}/${key}`,
        '--content-type',
        contentType,
        '--cache-control',
        cacheControl,
        '--only-show-errors',
      ]);
    },
    async putText(key, body, contentType, cacheControl) {
      const file = path.join(tmp, 'put.json');
      writeFileSync(file, body);
      await this.putFile(key, file, contentType, cacheControl);
    },
    async remove(key) {
      await run(['s3', 'rm', `s3://${bucket}/${key}`, '--only-show-errors']);
    },
  };
}

function awsRunner(env: NodeJS.ProcessEnv): Run {
  const account = env.R2_ACCOUNT_ID ?? '';
  if (!/^[0-9a-f]{32}$/.test(account))
    throw new Error('R2_ACCOUNT_ID is missing or not a Cloudflare account id.');
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY)
    throw new Error('R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are needed.');
  const childEnv = {
    PATH: env.PATH,
    HOME: env.HOME,
    AWS_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
    AWS_DEFAULT_REGION: 'auto',
    // R2 checks payloads its own way; newer AWS CLIs add checksums it doesn't need.
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
    AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
    AWS_PAGER: '',
  };
  const endpoint = `https://${account}.r2.cloudflarestorage.com`;
  return (args) =>
    new Promise((resolve, reject) =>
      execFile(
        'aws',
        [...args, '--endpoint-url', endpoint],
        { env: childEnv, maxBuffer: 64 << 20 },
        (error, stdout, stderr) =>
          // The endpoint holds the account id; keep it out of logs.
          error
            ? reject(
                new Error(
                  String(stderr || error.message)
                    .split(endpoint)
                    .join('<r2>'),
                ),
              )
            : resolve(stdout),
      ),
    );
}

const sha256Of = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });

/** `SHA256SUMS.txt` lines (`<hash>  <name>`, or `<hash> *<name>`), by file name. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (m) sums.set(path.basename(m[2]!), m[1]!.toLowerCase());
  }
  return sums;
}

/**
 * The release's DMGs and ZIPs in `dir`, with their size and SHA-256. The hash is computed from
 * the files themselves, the ones the workflow checked against `SHA256SUMS.txt`. When that file is
 * here too, each hash must match its line, so the feed never carries a hash the release didn't.
 */
export async function readLocalFiles(dir: string): Promise<Map<string, LocalFile>> {
  const sumsFile = path.join(dir, 'SHA256SUMS.txt');
  const sums = existsSync(sumsFile) ? parseSums(readFileSync(sumsFile, 'utf8')) : null;
  const files = new Map<string, LocalFile>();
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.dmg') && !name.endsWith('.zip')) continue;
    const file = path.join(dir, name);
    const sha256 = await sha256Of(file);
    if (sums && sums.get(name) !== sha256)
      throw new Error(`${name} does not match SHA256SUMS.txt. Download the release again.`);
    files.set(name, { path: file, size: statSync(file).size, sha256 });
  }
  return files;
}

async function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      channel: { type: 'string' },
      dir: { type: 'string' },
      'notes-file': { type: 'string' },
      date: { type: 'string' },
    },
  });
  const version = (values.version ?? '').replace(/^v/, '');
  const dir = values.dir ?? 'dist';
  const files = await readLocalFiles(dir);
  const channel = values.channel;
  if (channel !== 'alpha' && channel !== 'stable') throw new Error('--channel must be alpha or stable.');
  const notes = values['notes-file'] ? readFileSync(values['notes-file'], 'utf8') : '';
  const now = new Date().toISOString();
  const store = awsStore(process.env.R2_BUCKET || 'strukt', awsRunner(process.env));
  const result = await publishRelease({
    store,
    version,
    channel,
    files,
    notes,
    date: values.date || now,
    now,
    log: (line) => console.log(line),
  });
  console.log(
    `Done: ${version} is on ${result.channels.join(' and ')}. Uploaded ${result.uploaded.length} files, ` +
      `${result.skipped.length} were already there, removed ${result.removed.length} old ones.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
