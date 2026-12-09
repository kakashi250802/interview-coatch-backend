import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { isBlockedAddress, v6parts, checkUrl, htmlToText, decodeEntities, extractLink } from './extract.mjs';

test('blocks private, loopback, link-local, CGNAT, metadata and other special IPv4 ranges', () => {
  for (const ip of ['127.0.0.1', '127.255.255.254', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '100.127.255.255', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.10', '198.18.0.1', '240.0.0.1']) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test('allows public IPv4', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '93.184.216.34']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('blocks special IPv6 ranges, including IPv4-mapped private addresses', () => {
  for (const ip of ['::1', '::', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '::ffff:169.254.169.254', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', '2001:db8::1', '2001:0:4136:e378::1',
    '::127.0.0.1', 'fd00:ec2::254', '[::1]', 'fec0::1', '100::1']) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test('allows public IPv6', () => {
  for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '2a00:1450:4001:80b::200e']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('garbage is blocked', () => {
  for (const ip of ['', 'localhost', '999.1.1.1', 'abc', undefined]) assert.equal(isBlockedAddress(ip), true, String(ip));
});

test('v6parts expands :: and dotted tails', () => {
  assert.deepEqual(v6parts('::ffff:127.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
  assert.deepEqual(v6parts('2001:db8::1'), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
});

test('checkUrl: http(s) only, no credentials, standard ports, no private literals or local names', () => {
  for (const [url, code] of [
    ['ftp://example.com', 'bad_url'], ['file:///etc/passwd', 'bad_url'], ['javascript:alert(1)', 'bad_url'], ['not a url', 'bad_url'],
    ['http://user:pw@example.com', 'bad_url'], ['http://example.com:22/', 'bad_url'],
    ['http://127.0.0.1/', 'blocked_address'], ['http://169.254.169.254/latest/meta-data', 'blocked_address'], ['http://[::1]/', 'blocked_address'],
    ['http://[::ffff:127.0.0.1]/', 'blocked_address'], ['http://localhost:8080/', 'blocked_address'], ['http://0x7f000001/', 'blocked_address'],
    ['http://2130706433/', 'blocked_address'], ['http://metadata.google.internal/', 'blocked_address'],
  ]) {
    assert.throws(() => checkUrl(url), (e) => e.code === code, url);
  }
  assert.equal(checkUrl('https://jobs.example.com/a?b=1').hostname, 'jobs.example.com');
});

test('a hostname resolving to a private address is refused at connect time', async () => {
  // "localhost." (trailing dot) passes the name check and resolves to 127.0.0.1: the socket's lookup refuses it.
  await assert.rejects(extractLink('http://localhost./'), (e) => e.code === 'blocked_address');
});

/** A fake one-hop fetch: `pages` maps a URL to [status, headers, body]. */
function fake(pages, seen = []) {
  return async (url) => {
    seen.push(url.toString());
    const [status, headers, body = ''] = pages[url.toString()] ?? [404, {}];
    const res = Readable.from([Buffer.from(body)]);
    return Object.assign(res, { statusCode: status, headers });
  };
}

test('redirects are re-checked: a redirect to a private or metadata address is refused', async () => {
  for (const target of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1/', 'http://[::1]/', 'file:///etc/passwd', 'http://10.0.0.5:8080/']) {
    const fetchOnce = fake({ 'https://jobs.example.com/a': [302, { location: target }] });
    await assert.rejects(extractLink('https://jobs.example.com/a', { fetchOnce }), (e) => ['blocked_address', 'bad_url'].includes(e.code), target);
  }
});

test('follows at most 3 redirects, then reads text/html', async () => {
  const page = '<html><body><h1>Scholarship call</h1><p>Applicants should have a strong academic record and leadership.</p></body></html>';
  const seen = [];
  const ok = fake({
    'https://a.example.com/': [301, { location: 'https://b.example.com/' }],
    'https://b.example.com/': [302, { location: '/c' }],
    'https://b.example.com/c': [307, { location: 'https://d.example.com/' }],
    'https://d.example.com/': [200, { 'content-type': 'text/html; charset=utf-8' }, page],
  }, seen);
  const r = await extractLink('https://a.example.com/', { fetchOnce: ok });
  assert.equal(seen.length, 4);
  assert.match(r.text, /^Scholarship call\n\nApplicants should/);
  assert.equal(r.url, 'https://d.example.com/');
  const loop = fake(Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`https://x${i}.example.com/`, [302, { location: `https://x${i + 1}.example.com/` }]])));
  await assert.rejects(extractLink('https://x0.example.com/', { fetchOnce: loop }), (e) => e.code === 'too_many_redirects');
});

test('only text/html and text/plain are read', async () => {
  const pdf = fake({ 'https://a.example.com/f.pdf': [200, { 'content-type': 'application/pdf' }, '%PDF'] });
  await assert.rejects(extractLink('https://a.example.com/f.pdf', { fetchOnce: pdf }), (e) => e.code === 'unsupported_type');
  const txt = fake({ 'https://a.example.com/t': [200, { 'content-type': 'text/plain' }, 'Line one of the visa information page.\n\n\n\nLine two with   extra spaces.'] });
  assert.equal((await extractLink('https://a.example.com/t', { fetchOnce: txt })).text, 'Line one of the visa information page.\n\nLine two with extra spaces.');
  const missing = fake({});
  await assert.rejects(extractLink('https://a.example.com/404', { fetchOnce: missing }), (e) => e.code === 'fetch_failed');
});

test('the text is capped at 20000 characters', async () => {
  const big = fake({ 'https://a.example.com/': [200, { 'content-type': 'text/plain' }, 'word '.repeat(10_000)] });
  assert.equal((await extractLink('https://a.example.com/', { fetchOnce: big })).text.length, 20_000);
});

test('htmlToText strips scripts, styles, nav and tags and keeps structure', () => {
  const html = `<html><head><title>Job</title><style>.a{}</style></head><body>
    <nav><a href="/">Home</a> Jobs</nav><script>alert("x")</script>
    <h1>Customer Success Manager</h1><p>We are hiring &amp; growing.<br>Remote&nbsp;OK</p>
    <ul><li>3 years&#39; experience</li><li>SaaS &#x2013; B2B</li></ul><footer>© Corp</footer><!-- hidden --></body></html>`;
  const text = htmlToText(html);
  assert.equal(text, 'Customer Success Manager\n\nWe are hiring & growing.\nRemote OK\n\n- 3 years\' experience\n- SaaS – B2B');
  assert.equal(decodeEntities('&lt;b&gt; &unknown; &#128512;'), '<b> &unknown; 😀');
});

test('jobPostingText reads schema.org JobPosting data', async () => {
  const { jobPostingText } = await import('./extract.mjs');
  const desc = '<h2>Mô tả công việc</h2><ul><li>Analyze business requirements and design SAP FI solutions.</li><li>Support month-end closing and VAT reports for the finance team.</li></ul><p>Yêu cầu: 3 năm kinh nghiệm SAP FI, tiếng Anh tốt.</p>';
  const html = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"SAP FI Consultant",
    "hiringOrganization":{"@type":"Organization","name":"LG CNS Việt Nam"},"jobLocation":{"address":{"addressLocality":"Hà Nội","addressCountry":"VN"}},
    "description":${JSON.stringify(desc)}}</script></head><body>menu menu</body></html>`;
  const text = jobPostingText(html);
  assert.match(text, /SAP FI Consultant/);
  assert.match(text, /LG CNS Việt Nam/);
  assert.match(text, /Hà Nội, VN/);
  assert.match(text, /- Analyze business requirements/);
  assert.equal(jobPostingText('<html><body>No data</body></html>'), null);
});

test('googleExport turns Docs / Sheets / Slides links into text exports', async () => {
  const { googleExport } = await import('./extract.mjs');
  const g = (u) => googleExport(new URL(u)).toString();
  assert.equal(g('https://docs.google.com/document/d/abc_123/edit?usp=sharing'), 'https://docs.google.com/document/d/abc_123/export?format=txt');
  assert.equal(g('https://docs.google.com/spreadsheets/d/xyz/edit#gid=0'), 'https://docs.google.com/spreadsheets/d/xyz/export?format=csv');
  assert.equal(g('https://docs.google.com/presentation/d/p1/edit'), 'https://docs.google.com/presentation/d/p1/export/txt');
  assert.equal(g('https://docs.google.com/document/d/e/2PACX/pub'), 'https://docs.google.com/document/d/e/2PACX/pub');
  assert.equal(g('https://example.com/a'), 'https://example.com/a');
});
