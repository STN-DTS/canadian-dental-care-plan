import { describe, expect, it } from 'vitest';

import { hasMismatchedOrigin, isJsonContentType } from '~/utils/request-utils';

describe('hasMismatchedOrigin', () => {
  it('returns false when Origin header is absent or matches expected origin', () => {
    const withoutOrigin = new Request('https://example.test/api/session', { method: 'POST' });
    const withMatchingOrigin = new Request('https://example.test/api/session', {
      method: 'POST',
      headers: { origin: 'https://example.test' },
    });

    expect(hasMismatchedOrigin(withoutOrigin)).toBe(false);
    expect(hasMismatchedOrigin(withMatchingOrigin)).toBe(false);
    expect(hasMismatchedOrigin(withMatchingOrigin, 'https://example.test')).toBe(false);
  });

  it.each(['https://evil.example.test', 'https://sibling.example.test', 'http://example.test', 'null', ''])('returns true when Origin is %j', (origin) => {
    const request = new Request('https://example.test/api/session', {
      method: 'POST',
      headers: { origin },
    });

    expect(hasMismatchedOrigin(request)).toBe(true);
    expect(hasMismatchedOrigin(request, 'https://example.test')).toBe(true);
  });
});

describe('isJsonContentType', () => {
  it.each(['application/json', 'application/json; charset=utf-8', 'APPLICATION/JSON ; charset=UTF-8', '  application/json  '])('returns true for %j', (contentType) => {
    const request = new Request('https://example.test/api/session', {
      method: 'POST',
      headers: { 'content-type': contentType },
    });

    expect(isJsonContentType(request)).toBe(true);
  });

  it.each([undefined, '', 'text/plain', 'application/x-www-form-urlencoded', 'application/json-patch+json', 'application/problem+json'])('returns false for %j', (contentType) => {
    const request = new Request('https://example.test/api/session', {
      method: 'POST',
      headers: contentType === undefined ? undefined : { 'content-type': contentType },
    });

    expect(isJsonContentType(request)).toBe(false);
  });
});
