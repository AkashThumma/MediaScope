import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDownloadFilename,
  extractCssUrls,
  extractFilename,
  formatBytes,
  formatDimensions,
  formatDuration,
  inferMediaInfo,
  normalizeUrlForDedup,
  parseDataUriMeta,
  parseSrcset,
  resolveUrl,
  sanitizeFilename
} from '../shared/url-utils.js';

test('resolveUrl handles relative, protocol-relative, data/blob and blocks unsafe schemes', () => {
  const base = 'https://example.com/articles/post.html';
  assert.equal(resolveUrl('/assets/pic.webp', base), 'https://example.com/assets/pic.webp');
  assert.equal(resolveUrl('//cdn.example.com/v.mp4', base), 'https://cdn.example.com/v.mp4');
  assert.equal(resolveUrl('data:image/png;base64,AAAA', base), 'data:image/png;base64,AAAA');
  assert.equal(resolveUrl('blob:https://example.com/1234', base), 'blob:https://example.com/1234');
  assert.equal(resolveUrl('javascript:alert(1)', base), null);
  assert.equal(resolveUrl('mailto:test@example.com', base), null);
  assert.equal(resolveUrl('#section', base), null);
});

test('normalizeUrlForDedup normalizes case, default ports, and fragments while keeping query', () => {
  assert.equal(
    normalizeUrlForDedup('HTTPS://Example.COM:443/img.jpg?w=800#hero'),
    'https://example.com/img.jpg?w=800'
  );
  assert.equal(
    normalizeUrlForDedup('http://Example.com:80/a.mp4#t=5'),
    'http://example.com/a.mp4'
  );
});

test('parseSrcset handles CDN commas inside URLs, data URIs, and descriptors', () => {
  const srcset = [
    'https://example.com/cdn-cgi/image/width=800,quality=85/photo.jpg 800w',
    'https://example.com/cdn-cgi/image/width=1600,quality=85/photo.jpg 1600w',
    'data:image/png;base64,iVBORw0KGgo= 2x'
  ].join(', ');

  const parsed = parseSrcset(srcset, 'https://example.com/');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].url, 'https://example.com/cdn-cgi/image/width=800,quality=85/photo.jpg');
  assert.equal(parsed[0].widthDescriptor, 800);
  assert.equal(parsed[1].url, 'https://example.com/cdn-cgi/image/width=1600,quality=85/photo.jpg');
  assert.equal(parsed[1].widthDescriptor, 1600);
  assert.equal(parsed[2].url, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(parsed[2].densityDescriptor, 2);

  const sloppy = parseSrcset('a.jpg, https://cdn.test/b.webp 1.5x,https://cdn.test/c.png', 'https://example.com/');
  assert.equal(sloppy.length, 3);
  assert.equal(sloppy[0].url, 'https://example.com/a.jpg');
  assert.equal(sloppy[1].densityDescriptor, 1.5);
  assert.equal(sloppy[2].url, 'https://cdn.test/c.png');
});

test('extractCssUrls parses quoted, unquoted, multiple, and SVG data URLs', () => {
  const css = `url("https://cdn.test/a(1).png"), url('/b.webp'), url(data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"></svg>)`;
  const urls = extractCssUrls(css, 'https://example.com/app.css');
  assert.deepEqual(urls, [
    'https://cdn.test/a(1).png',
    'https://example.com/b.webp',
    'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"></svg>'
  ]);
});

test('parseDataUriMeta computes exact decoded byte sizes', () => {
  const b64 = parseDataUriMeta('data:image/png;base64,SGVsbG8=');
  assert.equal(b64.mimeType, 'image/png');
  assert.equal(b64.byteSize, 5);

  const svg = parseDataUriMeta('data:image/svg+xml,<svg/>');
  assert.equal(svg.mimeType, 'image/svg+xml');
  assert.equal(svg.byteSize, 6);
});

test('inferMediaInfo classifies extensionless CDN URLs, GIFs, and manifests accurately', () => {
  const twimg = inferMediaInfo({ url: 'https://pbs.twimg.com/media/AbCdEf?format=jpg&name=large' });
  assert.equal(twimg.category, 'image');
  assert.equal(twimg.extension, 'jpg');

  const gif = inferMediaInfo({ url: 'https://media.giphy.com/media/xyz/giphy.gif' });
  assert.equal(gif.category, 'image');
  assert.equal(gif.isGif, true);

  const hls = inferMediaInfo({ url: 'https://stream.example.com/live/master.m3u8?token=abc' });
  assert.equal(hls.category, 'other');
  assert.equal(hls.isManifest, true);
  assert.equal(hls.formatLabel, 'HLS');

  const tagFallback = inferMediaInfo({ url: 'https://cdn.example.com/asset/99281', tagName: 'video' });
  assert.equal(tagFallback.category, 'video');

  const pdf = inferMediaInfo({ url: 'https://arxiv.org/pdf/2401.00001.pdf' });
  assert.equal(pdf.category, 'other');
  assert.equal(pdf.formatLabel, 'PDF');
  assert.equal(pdf.mimeType, 'application/pdf');
});

test('sanitizeFilename and buildDownloadFilename prevent illegal Windows paths and reserved names', () => {
  assert.equal(sanitizeFilename('CON.png'), '_CON.png');
  assert.equal(sanitizeFilename('a<b>c:d/e\\f|g?h*i.jpg'), 'a_b_c_d_e_f_g_h_i.jpg');
  assert.equal(extractFilename('https://pbs.twimg.com/media/Test?format=webp', 'webp'), 'Test.webp');

  const path = buildDownloadFilename(
    { url: 'https://cdn.example.com/hero:1.png', filename: 'hero:1.png', extension: 'png' },
    { saveSubfolder: 'MediaScope', groupByDomain: true },
    '',
    'news.example.com'
  );
  assert.equal(path, 'MediaScope/news.example.com/hero_1.png');
});

test('formatting helpers format bytes, dimensions, and durations cleanly', () => {
  assert.equal(formatBytes(0), '—');
  assert.equal(formatBytes(null), '—');
  assert.equal(formatBytes(1536), '1.50 KB');
  assert.equal(formatDimensions(1920, 1080), '1920 × 1080');
  assert.equal(formatDuration(125), '2:05');
});
