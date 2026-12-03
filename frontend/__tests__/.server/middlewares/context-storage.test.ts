import { RouterContextProvider } from 'react-router';

import { ROOT_CONTEXT, createContextKey, context as otelContext } from '@opentelemetry/api';
import type { Context, ContextManager } from '@opentelemetry/api';
import { Option } from 'effect';
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, vi } from 'vitest';

import { contextStorageMiddleware, findContext, getContext, getRequest, getUrl, runOutsideRequestContext } from '~/.server/middlewares/context-storage';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

function createAsyncLocalStorageContextManager(): ContextManager {
  const storage = new AsyncLocalStorage<Context>();

  return {
    active: () => storage.getStore() ?? ROOT_CONTEXT,
    with: (ctx, fn, thisArg, ...args) => storage.run(ctx, () => fn.apply(thisArg, args)),
    bind: (ctx, target) => target,
    enable() {
      return this;
    },
    disable() {
      storage.disable();
      return this;
    },
  };
}

function createMiddlewareArgs(urlValue = 'https://localhost:3000/en/protected/profile?return=documents'): Parameters<typeof contextStorageMiddleware>[0] {
  const context = new RouterContextProvider();
  const url = new URL(urlValue);
  const request = new Request(url, { method: 'POST' });

  return {
    context,
    params: {},
    request,
    url,
    pattern: '',
  };
}

function getThrownError(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error;
  }

  throw new Error('Expected function to throw');
}

describe('contextStorageMiddleware', () => {
  it('makes the current context, request, and url available inside the middleware chain', async () => {
    const response = new Response(null, { status: 204 });
    const args = createMiddlewareArgs();
    const next = vi.fn(async () => {
      await Promise.resolve();
      expect(getContext()).toBe(args.context);
      expect(getRequest()).toBe(args.request);
      expect(getUrl()).toBe(args.url);
      return response;
    });

    const result = await contextStorageMiddleware(args, next);

    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
  });

  it('isolates stored values between concurrent middleware chains', async () => {
    const firstArgs = createMiddlewareArgs('https://localhost:3000/en/protected/documents');
    const secondArgs = createMiddlewareArgs('https://localhost:3000/fr/protected/letters');
    let releaseFirstMiddleware!: () => void;
    const waitForSecondMiddleware = new Promise<void>((resolve) => {
      releaseFirstMiddleware = resolve;
    });

    const firstNext = vi.fn(async () => {
      expect(getContext()).toBe(firstArgs.context);
      expect(getRequest()).toBe(firstArgs.request);
      expect(getUrl()).toBe(firstArgs.url);
      await waitForSecondMiddleware;
      expect(getContext()).toBe(firstArgs.context);
      expect(getRequest()).toBe(firstArgs.request);
      expect(getUrl()).toBe(firstArgs.url);
      return new Response('first');
    });

    const secondNext = vi.fn(async () => {
      expect(getContext()).toBe(secondArgs.context);
      expect(getRequest()).toBe(secondArgs.request);
      expect(getUrl()).toBe(secondArgs.url);
      releaseFirstMiddleware();
      await Promise.resolve();
      expect(getContext()).toBe(secondArgs.context);
      expect(getRequest()).toBe(secondArgs.request);
      expect(getUrl()).toBe(secondArgs.url);
      return new Response('second');
    });

    const [firstResponse, secondResponse] = await Promise.all([contextStorageMiddleware(firstArgs, firstNext), contextStorageMiddleware(secondArgs, secondNext)]);

    expect(firstResponse).toBeInstanceOf(Response);
    expect(secondResponse).toBeInstanceOf(Response);

    if (!(firstResponse instanceof Response) || !(secondResponse instanceof Response)) {
      throw new Error('Expected both middleware chains to return a Response');
    }

    expect(await firstResponse.text()).toBe('first');
    expect(await secondResponse.text()).toBe('second');
  });
});

describe('findContext', () => {
  it('returns undefined outside middleware context', () => {
    expect(findContext()).toEqual(Option.none());
  });

  it('returns the current context inside middleware context', async () => {
    const args = createMiddlewareArgs();

    await contextStorageMiddleware(args, async () => {
      expect(findContext()).toEqual(Option.some(args.context));
      return await Promise.resolve(new Response(null, { status: 204 }));
    });
  });
});

describe('context storage getters', () => {
  it.each([
    ['getContext', getContext],
    ['getRequest', getRequest],
    ['getUrl', getUrl],
  ])('%s fails fast outside middleware context', (_getterName, getter) => {
    const error = getThrownError(() => getter());

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ errorCode: ErrorCodes.PLT_CTX_REQUEST_STORE_UNAVAILABLE, message: 'Request context is unavailable.' });
  });
});

describe('runOutsideRequestContext', () => {
  it('detaches both request AsyncLocalStorage and active OpenTelemetry context without altering the caller scope', async () => {
    const traceKey = createContextKey('test-trace');
    const contextManager = createAsyncLocalStorageContextManager();
    otelContext.setGlobalContextManager(contextManager);

    try {
      const args = createMiddlewareArgs();
      const requestOtelContext = ROOT_CONTEXT.setValue(traceKey, 'request-trace-a');

      await otelContext.with(requestOtelContext, async () => {
        await contextStorageMiddleware(args, async () => {
          expect(findContext()).toEqual(Option.some(args.context));
          expect(otelContext.active().getValue(traceKey)).toBe('request-trace-a');

          const detached = await runOutsideRequestContext(async () => {
            await Promise.resolve();
            return {
              requestContext: findContext(),
              otelTrace: otelContext.active().getValue(traceKey),
            };
          });

          expect(detached.requestContext).toEqual(Option.none());
          expect(detached.otelTrace).toBeUndefined();
          expect(findContext()).toEqual(Option.some(args.context));
          expect(otelContext.active().getValue(traceKey)).toBe('request-trace-a');

          return new Response(null, { status: 204 });
        });
      });
    } finally {
      otelContext.disable();
    }
  });
});
