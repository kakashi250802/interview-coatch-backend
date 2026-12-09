// POST /v1/extract-link {url} → {text, title}: reads a public job / scholarship / contest page as plain text.
// SSRF safety: http(s) only, standard ports, no credentials in the URL; every address the hostname resolves to
// must be public (checked inside the socket's DNS lookup, so a second lookup cannot swap in a private address);
// redirects are followed by hand (at most 3) and checked again; 10 s for the whole chain, 2 MB of body,
// text/html or text/plain only.
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

export const EXTRACT = { maxRedirects: 3, timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024, maxChars: 20_000 };
const PORTS = new Set(['', '80', '443', '8080', '8443']);
// Google export links redirect to googleusercontent.com hosts; those are public and checked like any other.

export class ExtractError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

// Address checks ---------------------------------------------------------------------------------------------
const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4int = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const inV4 = (ip, [base, bits]) => bits === 0 || (v4int(ip) >>> (32 - bits)) === (v4int(base) >>> (32 - bits));

/** The 8 hextets of an IPv6 address (handles "::" and an embedded dotted IPv4 tail). */
export function v6parts(ip) {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const n = v4int(tail[1]);
    s = s.slice(0, -tail[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, rest] = s.split('::');
  const a = head ? head.split(':') : [];
  const b = rest !== undefined && rest ? rest.split(':') : [];
  const fill = rest !== undefined ? Array(8 - a.length - b.length).fill('0') : [];
  return [...a, ...fill, ...b].map((h) => parseInt(h || '0', 16));
}
const v4from = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');

/** True for anything that is not a public unicast address (IPv4 or IPv6). Unparseable input is blocked. */
export function isBlockedAddress(ip) {
  const family = net.isIP(String(ip).replace(/^\[|\]$/g, '').split('%')[0]);
  if (family === 4) return V4_BLOCKED.some((r) => inV4(ip, r)) || ip === '255.255.255.255';
  if (family !== 6) return true;
  const p = v6parts(ip);
  const zeroHead = (k) => p.slice(0, k).every((h) => h === 0);
  if (zeroHead(6)) return true;                                     // ::, ::1, IPv4-compatible ::a.b.c.d
  if (zeroHead(5) && p[5] === 0xffff) return isBlockedAddress(v4from(p[6], p[7]));   // ::ffff:a.b.c.d
  if (p[0] === 0x64 && p[1] === 0xff9b) return isBlockedAddress(v4from(p[6], p[7])); // NAT64 64:ff9b::/96 (and /48)
  if (p[0] === 0x2002) return isBlockedAddress(v4from(p[1], p[2])); // 6to4
  if (p[0] === 0x2001 && p[1] === 0) return true;                   // Teredo
  if (p[0] === 0x2001 && p[1] === 0x0db8) return true;              // documentation
  if (p[0] === 0x0100 && p[1] === 0 && p[2] === 0 && p[3] === 0) return true; // discard 100::/64
  if ((p[0] & 0xfe00) === 0xfc00) return true;                      // unique local fc00::/7
  if ((p[0] & 0xffc0) === 0xfe80 || (p[0] & 0xffc0) === 0xfec0) return true;         // link-local, site-local
  if ((p[0] & 0xff00) === 0xff00) return true;                      // multicast
  if ((p[0] & 0xe000) !== 0x2000) return true;                      // only global unicast 2000::/3 is public
  return false;
}

/** Validates a URL string; returns a URL or throws ExtractError. */
export function checkUrl(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { throw new ExtractError('bad_url', 400); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ExtractError('bad_url', 400);
  if (url.username || url.password || !PORTS.has(url.port) || !url.hostname) throw new ExtractError('bad_url', 400);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedAddress(host)) throw new ExtractError('blocked_address', 400);
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host)) throw new ExtractError('blocked_address', 400);
  return url;
}

/** dns.lookup replacement for http(s).request that refuses private answers. */
export function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dns.lookup(hostname, { all: true, family: options?.family || 0 }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address))) return callback(new ExtractError('blocked_address', 400));
    if (options?.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

// Fetch ------------------------------------------------------------------------------------------------------
function request(url, signal) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method: 'GET', lookup: safeLookup, signal, autoSelectFamily: false,
      headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8', 'accept-language': 'vi-VN,vi;q=0.9,en;q=0.8', 'accept-encoding': 'gzip, deflate, br' },
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

function readCapped(res, max) {
  const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
  const stream = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate())
    : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let done = false;
    const finish = () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } };
    stream.on('data', (c) => {
      if (done) return;
      const room = max - size;
      chunks.push(room < c.length ? c.subarray(0, room) : c); size += Math.min(room, c.length);
      if (size >= max) { finish(); res.destroy(); }                 // cap reached: use what we have
    });
    stream.on('end', finish);
    stream.on('error', (e) => (done ? null : reject(e)));
  });
}

function decode(buffer, contentType) {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  charset ??= /<meta[^>]+charset=["']?([\w-]+)/i.exec(buffer.subarray(0, 4096).toString('latin1'))?.[1];
  try { return new TextDecoder(charset || 'utf-8').decode(buffer); } catch { return new TextDecoder('utf-8').decode(buffer); }
}

/** Fetches a public page and returns { text, title, url }. Throws ExtractError. */
/** Google Docs / Sheets / Slides links → their plain-text export (the editor page draws text on a canvas). */
export function googleExport(url) {
  if (url.hostname !== 'docs.google.com' || url.pathname.includes('/d/e/')) return url;
  const m = url.pathname.match(/^\/(document|spreadsheets|presentation)\/d\/([\w-]+)/);
  if (!m) return url;
  const [, kind, id] = m;
  const path = kind === 'document' ? `document/d/${id}/export?format=txt` : kind === 'spreadsheets' ? `spreadsheets/d/${id}/export?format=csv` : `presentation/d/${id}/export/txt`;
  return new URL(`https://docs.google.com/${path}`);
}

export async function extractLink(raw, { timeoutMs = EXTRACT.timeoutMs, fetchOnce = request } = {}) {
  let url = googleExport(checkUrl(raw));
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    for (let hop = 0; ; hop++) {
      const res = await fetchOnce(url, signal);
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hop >= EXTRACT.maxRedirects) throw new ExtractError('too_many_redirects', 502);
        url = checkUrl(new URL(res.headers.location, url).toString());
        continue;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); throw new ExtractError('fetch_failed', 502); }
      const type = String(res.headers['content-type'] ?? '').toLowerCase();
      const html = /^(text\/html|application\/xhtml\+xml)/.test(type);
      if (!html && !type.startsWith('text/plain') && !type.startsWith('text/csv')) { res.destroy(); throw new ExtractError('unsupported_type', 415); }
      const body = decode(await readCapped(res, EXTRACT.maxBytes), type);
      const title = html ? htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '').slice(0, 200) : '';
      // Job boards embed the posting as schema.org JobPosting data: cleaner than the page text when present.
      const text = ((html && jobPostingText(body)) || (html ? htmlToText(body) : tidy(body))).slice(0, EXTRACT.maxChars);
      if (text.length < 40) throw new ExtractError('no_text', 422);
      return { text, title, url: url.toString() };
    }
  } catch (error) {
    if (error instanceof ExtractError) throw error;
    if (error.name === 'AbortError' || error.name === 'TimeoutError' || signal.aborted) throw new ExtractError('timeout', 504);
    throw new ExtractError('fetch_failed', 502);
  }
}

// HTML → text --------------------------------------------------------------------------------------------------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', laquo: '«', raquo: '»' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const tidy = (s) => s.replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim()).join('\n')
  .replace(/\n{3,}/g, '\n\n').trim();

export function htmlToText(html) {
  const s = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|footer|aside|form|iframe|template|button|select|canvas|object)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/i, ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|article|main|header|h[1-6]|ul|ol|tr|table|blockquote|pre|dd|dt|dl)\b[^>]*>/gi, '\n')
    .replace(/<\/?(td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return tidy(decodeEntities(s)).replace(/^- *$/gm, '').replace(/\n{3,}/g, '\n\n');
}

// schema.org JobPosting ----------------------------------------------------------------------------------------
/** The JobPosting in a page's JSON-LD as readable text (title, company, place, salary, description…), or null. */
export function jobPostingText(html) {
  const blocks = [...String(html).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const find = (x) => {
    if (Array.isArray(x)) { for (const y of x) { const f = find(y); if (f) return f; } return null; }
    if (!x || typeof x !== 'object') return null;
    if (x['@graph']) return find(x['@graph']);
    const t = x['@type'];
    return t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting')) ? x : null;
  };
  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : Array.isArray(v) ? v.map(str).filter(Boolean).join(', ')
    : v && typeof v === 'object' ? str(v.name ?? v.value) : '');
  for (const block of blocks) {
    let job;
    try { job = find(JSON.parse(block.trim())); } catch { continue; }
    if (!job) continue;
    const loc = (Array.isArray(job.jobLocation) ? job.jobLocation[0] : job.jobLocation)?.address;
    const salary = job.baseSalary?.value;
    const lines = [
      str(job.title), str(job.hiringOrganization),
      loc && typeof loc === 'object' ? [loc.addressLocality, loc.addressRegion, loc.addressCountry].map(str).filter(Boolean).join(', ') : str(loc),
      str(job.employmentType),
      salary && typeof salary === 'object' ? [[salary.minValue, salary.maxValue].filter((v) => v != null).join('–'), str(job.baseSalary.currency), str(salary.unitText)].filter(Boolean).join(' ') : '',
      ...['description', 'responsibilities', 'qualifications', 'skills', 'experienceRequirements', 'educationRequirements', 'jobBenefits']
        .map((k) => str(job[k])).filter(Boolean).map((v) => (/[<&]/.test(v) ? htmlToText(decodeEntities(v)) : v)),
    ].filter(Boolean).map((line) => decodeEntities(line).trim());
    const text = lines.join('\n\n');
    if (text.length >= 200) return text;
  }
  return null;
}
