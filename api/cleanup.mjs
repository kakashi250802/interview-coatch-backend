// Deletes answer recordings older than RECORDING_DAYS (default 30) from the `recordings` bucket, as the
// privacy policy promises, and clears attempts.audio_path for them. Runs daily from
// interviewcoach-cleanup.timer. Usage: node cleanup.mjs [--dry-run]
// Files are removed through the Storage API so the stored objects go too, not only the storage.objects rows.
import { config } from './config.mjs';

const BUCKET = 'recordings';
const PAGE = 1000;          // Storage list page size
const DELETE_BATCH = 100;   // paths per Storage DELETE
const PATCH_BATCH = 50;     // paths per PostgREST PATCH (each path is matched in two spellings)
const MAX_DEPTH = 4;        // recordings/<user id>/<file>; deeper folders are walked defensively

/** Objects created before this instant are expired. */
export function cutoff(now, days) {
  if (!Number.isFinite(days) || days <= 0) throw new Error(`RECORDING_DAYS must be a positive number, got ${days}`);
  return new Date(now.getTime() - days * 86_400_000);
}

/**
 * Splits one Storage list page into sub-folders to walk and expired file paths.
 * Folders come back with id null; files have an id and created_at.
 */
export function classify(items, prefix, before) {
  const folders = []; const expired = []; let files = 0;
  for (const item of items) {
    if (!item?.name) continue;
    const path = `${prefix}${item.name}`;
    if (item.id == null) { folders.push(`${path}/`); continue; }
    files++;
    const created = new Date(item.created_at ?? item.updated_at);
    if (!Number.isNaN(created.getTime()) && created < before) expired.push(path);
  }
  return { folders, expired, files };
}

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** PostgREST filter matching attempts.audio_path stored as `<user>/<file>` or `recordings/<user>/<file>`. */
export function audioPathFilter(paths) {
  const values = paths.flatMap((p) => [p, `${BUCKET}/${p}`]).map((v) => `"${v.replace(/["\\]/g, '\\$&')}"`);
  return `in.(${values.join(',')})`;
}

async function service(path, init = {}) {
  const r = await fetch(`${config.supabase}${path}`, {
    ...init,
    headers: { apikey: config.service, authorization: `Bearer ${config.service}`, 'content-type': 'application/json', ...init.headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function listAll(prefix) {
  const items = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await service(`/storage/v1/object/list/${BUCKET}`, {
      method: 'POST',
      body: JSON.stringify({ prefix, limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } }),
    });
    items.push(...page);
    if (page.length < PAGE) return items;
  }
}

/** Walks the bucket from the root and returns expired object paths plus scan counts. */
export async function findExpired(before) {
  const expired = []; let files = 0; let folders = 0;
  const queue = [{ prefix: '', depth: 0 }];
  while (queue.length) {
    const { prefix, depth } = queue.shift();
    const found = classify(await listAll(prefix), prefix, before);
    files += found.files;
    expired.push(...found.expired);
    if (depth < MAX_DEPTH) for (const f of found.folders) { folders++; queue.push({ prefix: f, depth: depth + 1 }); }
  }
  return { expired, files, folders };
}

export async function run({ dryRun = false, now = new Date(), log = console.log } = {}) {
  for (const key of ['supabase', 'service']) if (!config[key]) throw new Error(`missing config: ${key}`);
  const before = cutoff(now, config.recordingDays);
  log(`recording cleanup${dryRun ? ' (dry run)' : ''}: deleting objects in '${BUCKET}' created before ${before.toISOString()} (${config.recordingDays} days)`);

  const { expired, files, folders } = await findExpired(before);
  log(`scanned ${folders} folders, ${files} files; ${expired.length} expired`);
  if (dryRun || expired.length === 0) return { scanned: files, expired: expired.length, deleted: 0, cleared: 0 };

  let deleted = 0; let cleared = 0;
  // Clear the rows first: if a run stops halfway, the files are still listed and the next run finishes them.
  for (const batch of chunk(expired, PATCH_BATCH)) {
    const q = new URLSearchParams({ audio_path: audioPathFilter(batch), select: 'id' });
    const rows = await service(`/rest/v1/attempts?${q}`, {
      method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify({ audio_path: null }),
    });
    cleared += rows.length;
  }
  for (const batch of chunk(expired, DELETE_BATCH)) {
    const removed = await service(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', body: JSON.stringify({ prefixes: batch }) });
    deleted += removed.length;
  }
  log(`deleted ${deleted} of ${expired.length} expired files; cleared audio_path on ${cleared} attempts`);
  return { scanned: files, expired: expired.length, deleted, cleared };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run({ dryRun: process.argv.includes('--dry-run') }).catch((error) => {
    console.error(`recording cleanup failed: ${error.message}`);
    process.exit(1);
  });
}
