const MAX_VISIBLE_DIGITS = 5;
const MIN_PARTIAL_MASK_DIGITS = 6;

/**
 * Masks all digits of a confirmation code except at most the trailing five digits.
 * Enforces masking at least half of all digits, and masks all digits when fewer than six exist.
 */
export function maskApplicationConfirmationCode(code: string): string {
  let totalDigits = 0;

  for (const char of code) {
    if (char >= '0' && char <= '9') {
      totalDigits += 1;
    }
  }

  const visibleDigits = totalDigits < MIN_PARTIAL_MASK_DIGITS ? 0 : Math.min(MAX_VISIBLE_DIGITS, Math.floor(totalDigits / 2));
  const digitsToMask = totalDigits - visibleDigits;
  let maskedCount = 0;

  return code.replace(/\d/g, (digit) => {
    if (maskedCount < digitsToMask) {
      maskedCount += 1;
      return '*';
    }

    return digit;
  });
}
