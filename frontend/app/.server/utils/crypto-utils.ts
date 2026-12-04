import { Buffer, atob } from 'node:buffer';
import type { webcrypto } from 'node:crypto';
import { createHash, randomInt, subtle } from 'node:crypto';

import { createLogger } from '~/.server/logging';
/**
 * Useful utility functions for crypto stuff.
 */
import { ATTR_CDCP_CRYPTO_KEY_USAGE } from '~/.server/logging/log-attributes';

type CryptoKeyAlgorithm = 'encrypt' | 'decrypt' | 'sign' | 'verify';

/**
 * Generate a cryptographically random string using only hex characters.
 */
export function randomHexString(len: number): string {
  return randomString(len, '0123456789abcdef');
}

/**
 * Generate a cryptographically random string using the provided characters, or alphanumeric characters if none are provided.
 */
export function randomString(length: number, allowedChars = '0123456789abcdefghijklmnopqrstuvwxyz'): string {
  if (length <= 0 || allowedChars.length === 0) {
    return '';
  }

  return Array.from({ length }, () => allowedChars[randomInt(0, allowedChars.length)]).join('');
}

/**
 * Generate a JWK ID from the modulus of the JWK.
 */
export function generateJwkId(jwk: webcrypto.JsonWebKey) {
  return createHash('md5')
    .update(jwk.n ?? '')
    .digest('hex');
}

/**
 * Converts a PEM encoded string to a webcrypto CryptoKey.
 */
export async function generateCryptoKey(pem: string, algorithm: CryptoKeyAlgorithm): Promise<webcrypto.CryptoKey> {
  const log = createLogger('crypto-utils/generateCryptoKey');
  log.trace('Converting PEM to CryptoKey', { [ATTR_CDCP_CRYPTO_KEY_USAGE]: algorithm });

  switch (algorithm) {
    case 'encrypt': {
      const keyData = Buffer.from(atob(pem), 'ascii');
      const algorithm: webcrypto.RsaHashedImportParams = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;
      const keyUsages: Array<webcrypto.KeyUsage> = ['encrypt', 'wrapKey'] as const;

      return await subtle.importKey('spki', keyData, algorithm, true, keyUsages);
    }

    case 'decrypt': {
      const keyData = Buffer.from(atob(pem), 'ascii');
      const algorithm: webcrypto.RsaHashedImportParams = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;
      const keyUsages: Array<webcrypto.KeyUsage> = ['decrypt', 'unwrapKey'] as const;

      return await subtle.importKey('pkcs8', keyData, algorithm, true, keyUsages);
    }

    case 'sign': {
      const keyData = Buffer.from(atob(pem), 'ascii');
      const algorithm: webcrypto.RsaHashedImportParams = { name: 'RSA-PSS', hash: 'SHA-256' } as const;
      const keyUsages: Array<webcrypto.KeyUsage> = ['sign'] as const;

      return await subtle.importKey('pkcs8', keyData, algorithm, true, keyUsages);
    }

    case 'verify': {
      const keyData = Buffer.from(atob(pem), 'ascii');
      const algorithm: webcrypto.RsaHashedImportParams = { name: 'RSA-PSS', hash: 'SHA-256' } as const;
      const keyUsages: Array<webcrypto.KeyUsage> = ['verify'] as const;

      return await subtle.importKey('spki', keyData, algorithm, true, keyUsages);
    }
  }
}
