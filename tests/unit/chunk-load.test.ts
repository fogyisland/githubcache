import { describe, it, expect } from 'vitest';
import { isChunkLoadError, isChunkResourceUrl } from '@/lib/errors/chunk-load';

describe('chunk load error detection', () => {
  it('recognizes ChunkLoadError by name', () => {
    const err = new Error('Loading chunk 1216 failed.');
    err.name = 'ChunkLoadError';
    expect(isChunkLoadError(err)).toBe(true);
  });

  it('recognizes webpack loading chunk messages', () => {
    expect(
      isChunkLoadError({
        message:
          'Loading chunk 1216 failed. (error: https://github.pudafo.com/_next/static/chunks/1216-51f7ebddda12ce5f.js)',
      }),
    ).toBe(true);
    expect(isChunkLoadError({ message: 'Failed to fetch dynamically imported module' })).toBe(true);
  });

  it('ignores unrelated errors', () => {
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('matches next static chunk and css urls', () => {
    expect(
      isChunkResourceUrl('https://github.pudafo.com/_next/static/chunks/1216-51f7ebddda12ce5f.js'),
    ).toBe(true);
    expect(isChunkResourceUrl('https://github.pudafo.com/_next/static/css/app.css')).toBe(true);
    expect(isChunkResourceUrl('https://github.pudafo.com/logo.png')).toBe(false);
  });
});
