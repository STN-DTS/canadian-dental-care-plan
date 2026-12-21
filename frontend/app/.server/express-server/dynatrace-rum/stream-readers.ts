import type { Request } from 'express';
import type { Response as UndiciResponse } from 'undici';

/** Discriminated outcome returned by {@link readBoundedRawBody}. */
export type BodyReadResult = Readonly<{ ok: true; body: Buffer }> | Readonly<{ ok: false; reason: 'too_large' | 'timeout' | 'invalid' }>;

/** Discriminated outcome returned by {@link readBoundedResponseText}. */
export type ResponseTextReadResult = Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; reason: 'too_large' }>;

/**
 * Reads an incoming Express request body up to `maxBytes` within `timeoutMs`, returning a
 * discriminated {@link BodyReadResult} instead of throwing local control-flow exceptions.
 *
 * Enforces both declared `Content-Length` and actual streamed bytes, pauses oversized streams,
 * and rejects slow-POST timeouts or premature client disconnects (`close` while `!request.complete`).
 */
export async function readBoundedRawBody(request: Request, maxBytes: number, timeoutMs: number): Promise<BodyReadResult> {
  const declaredLength = request.get('content-length');

  if (declaredLength !== undefined) {
    const parsedLength = Number(declaredLength);

    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      return { ok: false, reason: 'invalid' };
    }

    if (parsedLength > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
  }

  if (request.readableEnded) {
    return { ok: true, body: Buffer.alloc(0) };
  }

  return await new Promise<BodyReadResult>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: BodyReadResult) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      request.off('close', onClose);
      resolve(result);
    };

    const timer = setTimeout(() => {
      request.pause();
      finish({ ok: false, reason: 'timeout' });
    }, timeoutMs);

    const onData = (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buffer.byteLength;

      if (totalBytes > maxBytes) {
        request.pause();
        finish({ ok: false, reason: 'too_large' });
        return;
      }

      chunks.push(buffer);
    };

    const onEnd = () => finish({ ok: true, body: Buffer.concat(chunks, totalBytes) });
    const onError = () => finish({ ok: false, reason: 'invalid' });

    const onClose = () => {
      if (!request.complete) {
        finish({ ok: false, reason: 'invalid' });
      }
    };

    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
    request.on('close', onClose);
  });
}

/**
 * Reads a UTF-8 upstream Undici response body up to `maxBytes`, cancelling the stream and
 * returning `{ ok: false, reason: 'too_large' }` if the limit is exceeded.
 */
export async function readBoundedResponseText(response: UndiciResponse, maxBytes: number): Promise<ResponseTextReadResult> {
  if (!response.body) {
    return { ok: true, text: '' };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let exceeded = false;

  try {
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      totalBytes += value.byteLength;

      if (totalBytes > maxBytes) {
        exceeded = true;
        break;
      }

      chunks.push(value);
    }

    if (exceeded) {
      await reader.cancel();
      return { ok: false, reason: 'too_large' };
    }

    return { ok: true, text: Buffer.concat(chunks, totalBytes).toString('utf8') };
  } finally {
    reader.releaseLock();
  }
}
