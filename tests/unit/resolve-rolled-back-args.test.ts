import { describe, it, expect } from 'vitest';
import {
  parseResolveArgs,
  isMigrationName,
} from '../../scripts/resolve-rolled-back-migrations';

/**
 * M42 — `npm run db:resolve-rolled-back` pointed at a script that did not
 * exist. These tests pin the argument contract of the replacement:
 * a typo must never be interpreted as "resolve everything".
 */
describe('parseResolveArgs', () => {
  it('treats an empty argv as read-only (list mode)', () => {
    const parsed = parseResolveArgs([]);
    expect(parsed.all).toBe(false);
    expect(parsed.names).toEqual([]);
    expect(parsed.invalid).toEqual([]);
  });

  it('recognises --all', () => {
    const parsed = parseResolveArgs(['--all']);
    expect(parsed.all).toBe(true);
    expect(parsed.names).toEqual([]);
    expect(parsed.invalid).toEqual([]);
  });

  it('accepts well-formed migration names', () => {
    const parsed = parseResolveArgs([
      '20260917121200_add_request_log_error',
      '20260101000000_init',
    ]);
    expect(parsed.names).toEqual([
      '20260917121200_add_request_log_error',
      '20260101000000_init',
    ]);
    expect(parsed.invalid).toEqual([]);
  });

  it('rejects malformed names instead of silently ignoring them', () => {
    const parsed = parseResolveArgs(['not-a-migration', '20260917_add', '--force']);
    expect(parsed.names).toEqual([]);
    expect(parsed.invalid).toEqual(['not-a-migration', '20260917_add', '--force']);
  });

  it('keeps --all and explicit names side by side', () => {
    const parsed = parseResolveArgs(['--all', '20260101000000_init']);
    expect(parsed.all).toBe(true);
    expect(parsed.names).toEqual(['20260101000000_init']);
  });
});

describe('isMigrationName', () => {
  it('accepts Prisma-style timestamps with a snake_case suffix', () => {
    expect(isMigrationName('20260917121200_add_request_log_error')).toBe(true);
    expect(isMigrationName('20260917121200_init')).toBe(true);
  });

  it('rejects anything that is not a migration directory name', () => {
    expect(isMigrationName('')).toBe(false);
    expect(isMigrationName('init')).toBe(false);
    expect(isMigrationName('20260917121200')).toBe(false);
    expect(isMigrationName('20260917121200_Add_Request_Log')).toBe(false);
    expect(isMigrationName('../../etc/passwd')).toBe(false);
  });
});
