/**
 * Returns `true` when the request carries an `Origin` header whose value does
 * not match `expectedOrigin` (defaults to the origin of `request.url`).
 *
 * Pair with `csrfMiddleware` (which enforces `Sec-Fetch-Site`) when missing
 * `Origin` headers must also be rejected.
 */
export function hasMismatchedOrigin(request: Request, expectedOrigin = new URL(request.url).origin): boolean {
  const origin = request.headers.get('origin');
  return origin !== null && origin !== expectedOrigin;
}

/**
 * Returns `true` when the request's `Content-Type` media type is `application/json`,
 * ignoring case, surrounding whitespace, and parameters such as `; charset=utf-8`.
 */
export function isJsonContentType(request: Request): boolean {
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}
