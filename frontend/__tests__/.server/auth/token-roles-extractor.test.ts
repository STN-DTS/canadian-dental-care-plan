import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DefaultTokenRolesExtractor } from '~/.server/auth/token-roles-extractor';

vi.mock(import('jose'), () => ({
  createRemoteJWKSet: vi.fn(),
  decodeJwt: vi.fn(),
  jwtVerify: vi.fn(),
}));

describe('DefaultTokenRolesExtractor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('extract without JWKS URL', () => {
    it('returns an empty array when the token is undefined', async () => {
      const extractor = new DefaultTokenRolesExtractor('audience', 'issuer');

      expect(await extractor.extract(undefined)).toEqual([]);
      expect(decodeJwt).not.toHaveBeenCalled();
      expect(jwtVerify).not.toHaveBeenCalled();
    });

    it('returns an empty array if the decoded token does not contain roles', async () => {
      const extractor = new DefaultTokenRolesExtractor('audience', 'issuer');
      vi.mocked(decodeJwt).mockReturnValue({});

      expect(await extractor.extract('token')).toEqual([]);
      expect(createRemoteJWKSet).not.toHaveBeenCalled();
    });

    it('returns the roles from the decoded token', async () => {
      const extractor = new DefaultTokenRolesExtractor('audience', 'issuer');
      vi.mocked(decodeJwt).mockReturnValue({ roles: ['admin'] });

      expect(await extractor.extract('token')).toEqual(['admin']);
    });

    it('returns an empty array when decodeJwt throws', async () => {
      const extractor = new DefaultTokenRolesExtractor('audience', 'issuer');
      vi.mocked(decodeJwt).mockImplementation(() => {
        throw new Error('malformed jwt');
      });

      expect(await extractor.extract('bad-token')).toEqual([]);
    });
  });

  describe('extract with JWKS URL', () => {
    const jwksUrl = 'https://auth.example.com/jwks.json';

    it('creates the remote JWK set once and reuses it across extract calls', async () => {
      const remoteJwkSet = vi.fn() as unknown as ReturnType<typeof createRemoteJWKSet>;
      vi.mocked(createRemoteJWKSet).mockReturnValue(remoteJwkSet);
      vi.mocked(jwtVerify)
        .mockResolvedValueOnce({ payload: { roles: ['admin'] }, protectedHeader: { alg: 'RS256' }, key: new Uint8Array() })
        .mockResolvedValueOnce({ payload: { roles: undefined }, protectedHeader: { alg: 'RS256' }, key: new Uint8Array() });

      const extractor = new DefaultTokenRolesExtractor('audience', 'issuer', jwksUrl);

      expect(await extractor.extract('token-1')).toEqual(['admin']);
      expect(await extractor.extract('token-2')).toEqual([]);

      expect(createRemoteJWKSet).toHaveBeenCalledExactlyOnceWith(new URL(jwksUrl));
      expect(jwtVerify).toHaveBeenCalledTimes(2);
      expect(jwtVerify).toHaveBeenNthCalledWith(1, 'token-1', remoteJwkSet, { audience: 'audience', issuer: 'issuer' });
      expect(jwtVerify).toHaveBeenNthCalledWith(2, 'token-2', remoteJwkSet, { audience: 'audience', issuer: 'issuer' });
    });

    it('returns an empty array when jwtVerify rejects', async () => {
      const remoteJwkSet = vi.fn() as unknown as ReturnType<typeof createRemoteJWKSet>;
      vi.mocked(createRemoteJWKSet).mockReturnValue(remoteJwkSet);
      vi.mocked(jwtVerify).mockRejectedValue(new Error('invalid signature'));

      const extractor = new DefaultTokenRolesExtractor('audience', 'issuer', jwksUrl);

      expect(await extractor.extract('invalid-token')).toEqual([]);
    });
  });
});
