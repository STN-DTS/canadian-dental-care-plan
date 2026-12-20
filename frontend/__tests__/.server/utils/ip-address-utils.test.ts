import { afterEach, describe, expect, it, vi } from 'vitest';

import { getEnv } from '~/.server/utils/env-utils';
import { getClientIpAddress } from '~/.server/utils/ip-address-utils';

vi.mock(import('~/.server/utils/env-utils'), () => ({
  getEnv: vi.fn(),
}));

describe('ip-address-utils', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('getClientIpAddress()', () => {
    it('should return first IP from "X-Forwarded-For" header', () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ NODE_ENV: 'production' });
      const request = new Request('https://example.com', {
        headers: { 'X-Forwarded-For': '1.2.3.4, 5.6.7.8' },
      });
      expect(getClientIpAddress(request)).toEqual('1.2.3.4');
    });

    it('should return null if missing "X-Forwarded-For" header', () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ NODE_ENV: 'production' });
      const request = new Request('https://example.com');
      expect(getClientIpAddress(request)).toBeNull();
    });

    it('should trim whitespace from first IP address', () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ NODE_ENV: 'production' });
      const request = new Request('https://example.com', {
        headers: { 'X-Forwarded-For': '    1.2.3.4    , 5.6.7.8' },
      });
      expect(getClientIpAddress(request)).toEqual('1.2.3.4');
    });

    it('should accept IPv6, strip optional ports and IPv6 zone IDs, and return null for invalid values', () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ NODE_ENV: 'production' });

      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': '198.51.100.7:54321' } }))).toBe('198.51.100.7');
      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': '2001:db8::1, 10.0.0.1' } }))).toBe('2001:db8::1');
      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': '[2001:db8::1]:443' } }))).toBe('2001:db8::1');
      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': 'fe80::1%eth0' } }))).toBe('fe80::1');

      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': 'not-an-ip' } }))).toBeNull();
      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': '999.999.999.999' } }))).toBeNull();
      expect(getClientIpAddress(new Request('https://example.com', { headers: { 'X-Forwarded-For': '   ' } }))).toBeNull();
    });

    it('should return "127.0.0.1" when NODE_ENV=development', () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ NODE_ENV: 'development' });
      const request = new Request('https://example.com', {});
      expect(getClientIpAddress(request)).toEqual('127.0.0.1');
    });
  });
});
