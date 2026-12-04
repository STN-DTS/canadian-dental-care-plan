import { describe, expect, it } from 'vitest';

import { cacheKey } from '~/.server/caching/cache';
import {
  AppealUploadEligibilityStorageKey,
  ClientApplicationStorageKey,
  ClientEligibilityStorageKey,
  DocumentUploadStorageKey,
  ProtectedApplicationStorageKey,
  PublicApplicationStorageKey,
  StatusStorageKey,
} from '~/.server/routes/data/session-storage-keys';

describe('session-storage-keys', () => {
  it('hashes sensitive client identifiers for eligibility keys without exposing raw values', () => {
    const appealKey = new AppealUploadEligibilityStorageKey({ clientNumber: '12345678901' });
    expect(appealKey._tag).toBe('AppealUploadEligibilityStorageKey');
    expect(appealKey.toStorageKey()).toBe(cacheKey('12345678901'));
    expect(appealKey.toStorageKey()).not.toContain('12345678901');

    const eligibilityFromList = new ClientEligibilityStorageKey({ clientNumbers: ['222', '111', '222'] });
    const eligibilityFromSorted = new ClientEligibilityStorageKey({ clientNumbers: ['111', '222'] });
    const eligibilityFromSingle = new ClientEligibilityStorageKey({ clientNumbers: '111' });

    expect(eligibilityFromList._tag).toBe('ClientEligibilityStorageKey');
    expect(eligibilityFromList.clientNumbers).toEqual(['111', '222']);
    expect(eligibilityFromList.toStorageKey()).toBe(eligibilityFromSorted.toStorageKey());
    expect(eligibilityFromList.toStorageKey()).toBe(cacheKey(['111', '222']));
    expect(eligibilityFromSingle.toStorageKey()).toBe(cacheKey('111'));
    expect(eligibilityFromSingle.toStorageKey()).not.toContain('111');
  });

  it('defaults ClientApplicationStorageKey to "default" while preserving an empty string as distinct', () => {
    expect(ClientApplicationStorageKey.default.toStorageKey()).toBe('default');
    expect(new ClientApplicationStorageKey({ applicationYearId: 'year-2026' }).toStorageKey()).toBe('year-2026');
    expect(new ClientApplicationStorageKey({ applicationYearId: '' }).toStorageKey()).toBe('');
  });

  it('preserves opaque flow IDs verbatim with distinct tags per namespace', () => {
    const flowId = '00000000-0000-4000-8000-000000000001';
    const keys = [new DocumentUploadStorageKey({ flowId }), new ProtectedApplicationStorageKey({ flowId }), new PublicApplicationStorageKey({ flowId }), new StatusStorageKey({ flowId })];

    expect(new Set(keys.map((key) => key._tag)).size).toBe(4);
    expect(keys.map((key) => key.toStorageKey())).toEqual([flowId, flowId, flowId, flowId]);
  });
});
