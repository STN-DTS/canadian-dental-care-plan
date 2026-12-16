import { expect, test } from 'vitest';

import { maskApplicationConfirmationCode } from '~/.server/logging/mask-application-confirmation-code';

test.each([
  ['2476124092174', '********92174'],
  ['247 612 409 2174', '*** *** **9 2174'],
  ['12345678901', '******78901'],
  ['1234567890', '*****67890'],
  ['123456789', '*****6789'],
  ['12345678', '****5678'],
  ['1234 5678', '**** 5678'],
  ['1234-56-78', '****-56-78'],
  ['APP-12345678-X', 'APP-****5678-X'],
  ['1234567', '****567'],
  ['123456', '***456'],
  ['12345', '*****'],
  ['1234', '****'],
  ['123', '***'],
  ['1', '*'],
  ['', ''],
])('masks confirmation-code digits keeping at most the trailing five and hiding at least half: %s', (code, expected) => {
  expect(maskApplicationConfirmationCode(code)).toBe(expected);
});
