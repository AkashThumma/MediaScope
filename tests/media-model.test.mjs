import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCategoryCounts,
  filterMediaItems,
  mergeAndDeduplicate,
  sortMediaItems
} from '../shared/media-model.js';

test('mergeAndDeduplicate merges provenance and prefers richer metadata while ignoring zero performance size', () => {
  const raw = [
    {
      url: 'https://example.com/hero.jpg#frag',
      sourceType: 'dom-img',
      sourceDetail: '<img> src',
      tagName: 'img',
      width: 1200,
      height: 800,
      alt: 'Hero Banner'
    },
    {
      url: 'https://example.com/hero.jpg',
      sourceType: 'performance',
      sourceDetail: 'Performance (img)',
      initiatorType: 'img',
      sizeBytes: 0 // Cross-origin without Timing-Allow-Origin
    },
    {
      url: 'https://example.com/hero.jpg',
      sourceType: 'meta-og',
      sourceDetail: '<meta og:image>',
      sizeBytes: 245000,
      sizeSource: 'performance'
    },
    {
      url: 'https://example.com/anim.gif',
      sourceType: 'dom-img',
      tagName: 'img',
      width: 320,
      height: 240
    },
    {
      url: 'https://example.com/clip.mp4',
      sourceType: 'dom-video',
      tagName: 'video',
      width: 1920,
      height: 1080,
      sizeBytes: 5400000
    },
    {
      url: 'https://example.com/track.mp3',
      sourceType: 'dom-audio',
      tagName: 'audio',
      duration: 185,
      sizeBytes: 3100000
    }
  ];

  const merged = mergeAndDeduplicate(raw, { deduplicateExact: true });
  assert.equal(merged.length, 4);

  const hero = merged[0];
  assert.equal(hero.occurrenceCount, 3);
  assert.equal(hero.sources.length, 3);
  assert.equal(hero.width, 1200);
  assert.equal(hero.height, 800);
  assert.equal(hero.sizeBytes, 245000);
  assert.equal(hero.alt, 'Hero Banner');

  const unmerged = mergeAndDeduplicate(raw, { deduplicateExact: false });
  assert.equal(unmerged.length, 6);
  const uniqueIds = new Set(unmerged.map((i) => i.id));
  assert.equal(uniqueIds.size, 6);
});

test('filterMediaItems, sortMediaItems, and computeCategoryCounts behave accurately', () => {
  const items = mergeAndDeduplicate([
    { url: 'https://ex.com/a.png', tagName: 'img', sourceType: 'dom-img', width: 24, height: 24, sizeBytes: 512 },
    { url: 'https://ex.com/b.gif', tagName: 'img', sourceType: 'css-bg', width: 400, height: 300, sizeBytes: 120000 },
    { url: 'https://ex.com/c.mp4', tagName: 'video', sourceType: 'dom-video', width: 1280, height: 720, sizeBytes: 2500000 },
    { url: 'https://ex.com/d.mp3', tagName: 'audio', sourceType: 'dom-audio', sizeBytes: 900000 },
    { url: 'https://ex.com/master.m3u8', sourceType: 'manifest-hls' }
  ]);

  const countsAll = computeCategoryCounts(items, {});
  assert.deepEqual(countsAll, { all: 5, image: 2, video: 1, audio: 1, other: 1 });

  const gifsOnly = filterMediaItems(items, { category: 'all', format: 'gif' });
  assert.equal(gifsOnly.length, 1);
  assert.equal(gifsOnly[0].filename, 'b.gif');

  const hdOnly = filterMediaItems(items, { category: 'all', minDimension: 'hd' });
  assert.equal(hdOnly.length, 1);
  assert.equal(hdOnly[0].filename, 'c.mp4');

  const hideTiny = filterMediaItems(items, { category: 'image', minDimension: 'hide-tiny' });
  assert.equal(hideTiny.length, 1);
  assert.equal(hideTiny[0].filename, 'b.gif');

  const sortedBySize = sortMediaItems(items, 'size-desc');
  assert.equal(sortedBySize[0].filename, 'c.mp4');
  assert.equal(sortedBySize[1].filename, 'd.mp3');
});
