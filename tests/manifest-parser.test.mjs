import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractJsonLdMedia,
  parseDashManifest,
  parseHlsManifest
} from '../shared/manifest-parser.js';

test('parseHlsManifest parses master playlist variants, audio renditions, and resolves relative URLs', () => {
  const m3u8 = `
#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360,CODECS="avc1.42e01e,mp4a.40.2",AUDIO="aac"
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4800000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.64002a,mp4a.40.2",AUDIO="aac"
1080p/index.m3u8
  `.trim();

  const parsed = parseHlsManifest(m3u8, 'https://cdn.example.com/video/master.m3u8');
  assert.ok(parsed);
  assert.equal(parsed.protocol, 'HLS');
  assert.equal(parsed.isMaster, true);
  assert.equal(parsed.variantCount, 2);
  assert.equal(parsed.variants[0].width, 1920);
  assert.equal(parsed.variants[0].height, 1080);
  assert.equal(parsed.variants[0].url, 'https://cdn.example.com/video/1080p/index.m3u8');
  assert.equal(parsed.renditions.length, 1);
  assert.equal(parsed.renditions[0].url, 'https://cdn.example.com/video/audio/en.m3u8');
});

test('parseHlsManifest parses media playlists with encryption detection', () => {
  const mediaM3u8 = `
#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example.com/k1"
#EXTINF:5.5,
seg1.ts
#EXTINF:4.5,
seg2.ts
#EXT-X-ENDLIST
  `.trim();

  const parsed = parseHlsManifest(mediaM3u8, 'https://cdn.example.com/stream/prog.m3u8');
  assert.ok(parsed);
  assert.equal(parsed.isMaster, false);
  assert.equal(parsed.segmentCount, 2);
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.segments[0].url, 'https://cdn.example.com/stream/seg1.ts');
  assert.equal(parsed.totalDuration, 10);
  assert.equal(parsed.hasEncryption, true);
  assert.equal(parsed.encryptionKeys[0].method, 'AES-128');
});

test('parseDashManifest parses MPD representations, BaseURLs, duration, and DRM detection', () => {
  const mpd = `
<?xml version="1.0" encoding="utf-8"?>
<MPD type="static" mediaPresentationDuration="PT2M15.5S">
  <Period>
    <AdaptationSet mimeType="video/mp4" codecs="avc1.64001f">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="Widevine"/>
      <Representation id="1" bandwidth="1500000" width="1280" height="720">
        <BaseURL>video_720p.mp4</BaseURL>
      </Representation>
      <Representation id="2" bandwidth="3200000" width="1920" height="1080">
        <BaseURL>video_1080p.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>
  `.trim();

  const parsed = parseDashManifest(mpd, 'https://cdn.example.com/dash/manifest.mpd');
  assert.ok(parsed);
  assert.equal(parsed.protocol, 'DASH');
  assert.equal(parsed.totalDuration, 135.5);
  assert.equal(parsed.variantCount, 2);
  assert.equal(parsed.variants[0].url, 'https://cdn.example.com/dash/video_1080p.mp4');
  assert.equal(parsed.hasEncryption, true);
  assert.ok(parsed.drmSystems.includes('Widevine'));
});

test('extractJsonLdMedia extracts VideoObject and ImageObject URLs', () => {
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: 'Demo Clip',
    duration: 'PT1M30S',
    thumbnailUrl: '/thumb.jpg',
    contentUrl: 'https://cdn.example.com/demo.mp4'
  });

  const items = extractJsonLdMedia(jsonLd, 'https://example.com/watch');
  assert.equal(items.length, 2);
  assert.equal(items[0].url, 'https://cdn.example.com/demo.mp4');
  assert.equal(items[0].duration, 90);
  assert.equal(items[1].url, 'https://example.com/thumb.jpg');
});
