import type { Response } from 'express';

/**
 * Sends an empty `Cache-Control: no-store` HTTP status response when headers have not yet been sent.
 *
 * Guarding `headersSent` and `writableEnded` prevents `ERR_HTTP_HEADERS_SENT` from escaping into
 * handler `catch` blocks (which would otherwise double-count circuit-breaker failures).
 */
export function sendNoStoreStatus(response: Response, statusCode: number): void {
  if (response.headersSent || response.writableEnded) {
    return;
  }

  response.setHeader('Cache-Control', 'no-store');
  response.status(statusCode).end();
}

/**
 * Sends a `text/plain; charset=utf-8` `Cache-Control: no-store` response when headers have not yet been sent.
 */
export function sendNoStoreText(response: Response, statusCode: number, body: string): void {
  if (response.headersSent || response.writableEnded) {
    return;
  }

  response.setHeader('Content-Type', 'text/plain; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.status(statusCode).send(body);
}
