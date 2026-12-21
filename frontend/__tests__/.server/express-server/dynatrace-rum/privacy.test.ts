import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { buildOutboundBeaconHeaders, hasControlCharacters, maskClientIp, normalizeClientIp, resolveIpRateLimitKey, sanitizeRefererOriginPath } from '~/.server/express-server/dynatrace-rum/privacy';

describe('hasControlCharacters', () => {
  it('returns false for empty, printable ASCII, and UTF-8 strings', () => {
    expect(hasControlCharacters('')).toBe(false);
    expect(hasControlCharacters('Mozilla/5.0 (Windows NT 10.0; Win64; x64) ~ Français')).toBe(false);
    expect(hasControlCharacters(' !~')).toBe(false);
  });

  it('returns true for ASCII control characters 0x00-0x1f and 0x7f', () => {
    expect(hasControlCharacters('abc\u0000def')).toBe(true);
    expect(hasControlCharacters('abc\tdef')).toBe(true);
    expect(hasControlCharacters('abc\ndef')).toBe(true);
    expect(hasControlCharacters('abc\rdef')).toBe(true);
    expect(hasControlCharacters('abc\u001fdef')).toBe(true);
    expect(hasControlCharacters('abc\u007fdef')).toBe(true);
  });
});

describe('normalizeClientIp', () => {
  it('normalizes plain IPv4, port-suffixed IPv4, and IPv4-mapped IPv6 addresses', () => {
    expect(normalizeClientIp(' 198.51.100.42 ')).toBe('198.51.100.42');
    expect(normalizeClientIp('198.51.100.42:54321')).toBe('198.51.100.42');
    expect(normalizeClientIp('::ffff:198.51.100.42')).toBe('198.51.100.42');
    expect(normalizeClientIp('::FFFF:198.51.100.42')).toBe('198.51.100.42');
    expect(normalizeClientIp('[::ffff:198.51.100.42]:443')).toBe('198.51.100.42');
  });

  it('normalizes plain, bracketed, port-suffixed, and zone-scoped IPv6 addresses', () => {
    expect(normalizeClientIp('2001:db8::1')).toBe('2001:db8::1');
    expect(normalizeClientIp('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normalizeClientIp('[2001:db8::1]:54321')).toBe('2001:db8::1');
    expect(normalizeClientIp('::1')).toBe('::1');
    expect(normalizeClientIp('::192.0.2.1')).toBe('::192.0.2.1');
    expect(normalizeClientIp('fe80::1%eth0')).toBe('fe80::1%eth0');
  });

  it('returns undefined for missing, empty, or malformed IP values', () => {
    expect(normalizeClientIp(undefined)).toBeUndefined();
    expect(normalizeClientIp('')).toBeUndefined();
    expect(normalizeClientIp('   ')).toBeUndefined();
    expect(normalizeClientIp('not-an-ip')).toBeUndefined();
    expect(normalizeClientIp('999.51.100.42')).toBeUndefined();
    expect(normalizeClientIp('198.51.100.42:notaport')).toBeUndefined();
    expect(normalizeClientIp('::ffff:999.0.0.1')).toBeUndefined();
    expect(normalizeClientIp('2001::db8::1')).toBeUndefined();
  });
});

describe('maskClientIp', () => {
  it('masks IPv4, port-suffixed IPv4, and IPv4-mapped IPv6 addresses to /24', () => {
    expect(maskClientIp('198.51.100.42')).toBe('198.51.100.0');
    expect(maskClientIp('198.51.100.42:54321')).toBe('198.51.100.0');
    expect(maskClientIp('::ffff:198.51.100.42')).toBe('198.51.100.0');
    expect(maskClientIp('[::ffff:198.51.100.42]:8080')).toBe('198.51.100.0');
  });

  it('masks IPv6 addresses to /48 including loopback, full form, bracketed port, and embedded IPv4', () => {
    expect(maskClientIp('2001:0db8:abcd:1234:5678::1')).toBe('2001:db8:abcd::');
    expect(maskClientIp('2001:0db8:0001:0002:0003:0004:0005:0006')).toBe('2001:db8:1::');
    expect(maskClientIp('[2001:0db8:abcd:1234::1]:54321')).toBe('2001:db8:abcd::');
    expect(maskClientIp('::1')).toBe('::');
    expect(maskClientIp('::')).toBe('::');
    expect(maskClientIp('::192.0.2.1')).toBe('192.0.2.0');
    expect(maskClientIp('2001:0db8:abcd::192.0.2.1')).toBe('2001:db8:abcd::');
  });

  it('strips IPv6 zone IDs when masking and rejects malformed or missing inputs', () => {
    expect(maskClientIp('fe80::1%eth0')).toBe('fe80::');
    expect(maskClientIp('[fe80::1%eth0]:54321')).toBe('fe80::');
    expect(maskClientIp(undefined)).toBeUndefined();
    expect(maskClientIp('')).toBeUndefined();
    expect(maskClientIp('not-an-ip')).toBeUndefined();
    expect(maskClientIp('2001::db8::1')).toBeUndefined();
  });
});

describe('sanitizeRefererOriginPath', () => {
  it('strips query strings and fragments while preserving origin and pathname for HTTP/HTTPS URLs', () => {
    expect(sanitizeRefererOriginPath('https://srv024.service.canada.ca/en/apply/personal-info?sin=123#step')).toBe('https://srv024.service.canada.ca/en/apply/personal-info');
    expect(sanitizeRefererOriginPath('  http://localhost:3000/fr/demande?token=secret#top  ')).toBe('http://localhost:3000/fr/demande');
    expect(sanitizeRefererOriginPath('https://example.canada.ca')).toBe('https://example.canada.ca/');
  });

  it('returns undefined for missing, relative, malformed, or non-HTTP(S) URLs', () => {
    expect(sanitizeRefererOriginPath(undefined)).toBeUndefined();
    expect(sanitizeRefererOriginPath('')).toBeUndefined();
    expect(sanitizeRefererOriginPath('/en/apply')).toBeUndefined();
    expect(sanitizeRefererOriginPath('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeRefererOriginPath('data:text/html,<h1>x</h1>')).toBeUndefined();
    expect(sanitizeRefererOriginPath('ftp://example.canada.ca/file')).toBeUndefined();
  });
});

describe('resolveIpRateLimitKey', () => {
  it('returns a deterministic 64-char SHA-256 hex digest that never contains the raw IP', () => {
    const ip = '198.51.100.42';
    const first = resolveIpRateLimitKey(ip);
    const second = resolveIpRateLimitKey(ip);

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain(ip);
    expect(first).not.toContain('198.51.100');
  });

  it('produces identical keys for equivalent IPv4 forms and groups IPv6 clients by subnet', () => {
    const plainIpv4 = resolveIpRateLimitKey('198.51.100.42');

    expect(resolveIpRateLimitKey('198.51.100.42:54321')).toBe(plainIpv4);
    expect(resolveIpRateLimitKey('::ffff:198.51.100.42')).toBe(plainIpv4);
    expect(resolveIpRateLimitKey('198.51.100.43')).not.toBe(plainIpv4);

    // express-rate-limit ipKeyGenerator defaults to /56 for IPv6.
    expect(resolveIpRateLimitKey('2001:db8:abcd:1200::1')).toBe(resolveIpRateLimitKey('2001:db8:abcd:1200::2'));
    expect(resolveIpRateLimitKey('2001:db8:abcd:1200::1')).not.toBe(resolveIpRateLimitKey('2001:db8:abcd:1300::1'));
  });

  it('hashes "unknown" when the IP is missing or invalid', () => {
    const expectedUnknown = createHash('sha256').update('unknown').digest('hex');

    expect(resolveIpRateLimitKey(undefined)).toBe(expectedUnknown);
    expect(resolveIpRateLimitKey('')).toBe(expectedUnknown);
    expect(resolveIpRateLimitKey('not-an-ip')).toBe(expectedUnknown);
  });
});

describe('buildOutboundBeaconHeaders', () => {
  it('sets Content-Type on POST and omits it on GET', () => {
    expect(buildOutboundBeaconHeaders({ method: 'POST' })).toEqual({
      'Content-Type': 'text/plain; charset=utf-8',
    });
    expect(buildOutboundBeaconHeaders({ method: 'GET' })).toEqual({});
  });

  it('allowlists, sanitizes, and masks all supported headers', () => {
    const headers = buildOutboundBeaconHeaders({
      method: 'POST',
      userAgent: '  Mozilla/5.0 CDCP-Test  ',
      referer: 'https://srv024.service.canada.ca/en/apply?sin=999#section',
      dtReferer: 'https://srv024.service.canada.ca/fr/demande?nas=888#etape',
      dnt: ' 1 ',
      clientIp: '198.51.100.42:54321',
    });

    expect(headers).toEqual({
      'Content-Type': 'text/plain; charset=utf-8',
      'User-Agent': 'Mozilla/5.0 CDCP-Test',
      Referer: 'https://srv024.service.canada.ca/en/apply',
      'x-dtreferer': 'https://srv024.service.canada.ca/fr/demande',
      DNT: '1',
      'X-Forwarded-For': '198.51.100.0',
    });
  });

  it('truncates User-Agent to 512 characters and rejects User-Agent containing control characters', () => {
    const longUa = 'A'.repeat(600);
    const truncated = buildOutboundBeaconHeaders({ method: 'GET', userAgent: `  ${longUa}  ` });

    expect(truncated['User-Agent']).toBe('A'.repeat(512));

    expect(buildOutboundBeaconHeaders({ method: 'GET', userAgent: 'Bad\r\nX-Injected: 1' })).toEqual({});
    expect(buildOutboundBeaconHeaders({ method: 'GET', userAgent: 'Bad\u0000UA' })).toEqual({});
    expect(buildOutboundBeaconHeaders({ method: 'GET', userAgent: '   ' })).toEqual({});
  });

  it('allowlists only DNT values "0" and "1" and omits invalid referers or IPs', () => {
    expect(buildOutboundBeaconHeaders({ method: 'GET', dnt: '0' })).toEqual({ DNT: '0' });
    expect(buildOutboundBeaconHeaders({ method: 'GET', dnt: '1' })).toEqual({ DNT: '1' });
    expect(
      buildOutboundBeaconHeaders({
        method: 'GET',
        dnt: 'yes',
        referer: 'javascript:alert(1)',
        dtReferer: '/relative/path',
        clientIp: 'not-an-ip',
      }),
    ).toEqual({});
  });

  it('masks IPv6 client IPs to /48 in X-Forwarded-For', () => {
    expect(
      buildOutboundBeaconHeaders({
        method: 'GET',
        clientIp: '[2001:0db8:abcd:1234::1]:54321',
      }),
    ).toEqual({
      'X-Forwarded-For': '2001:db8:abcd::',
    });
  });
});
