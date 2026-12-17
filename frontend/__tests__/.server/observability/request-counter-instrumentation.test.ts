import { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { createRequestCounterInstrumentation } from '~/.server/observability/request-counter-instrumentation';
import { matchRouteId } from '~/.server/utils/server-build-utils';
import type { Session } from '~/.server/web/session';

vi.mock(import('~/.server/utils/server-build-utils'), () => ({ matchRouteId: vi.fn() }));

type RequestInstrumentHook = (handler: () => Promise<{ statusCode: number; meta?: { url: URL; pattern: string } }>, info: { request: Request; context?: RouterContextProvider }) => Promise<void>;

function getRequestHook(): RequestInstrumentHook {
  let capturedHook: RequestInstrumentHook | undefined;
  const instrumentation = createRequestCounterInstrumentation();

  instrumentation.handler?.({
    instrument(hooks) {
      capturedHook = hooks.request as unknown as RequestInstrumentHook;
    },
  });

  if (!capturedHook) {
    throw new Error('Expected request instrumentation hook to be registered');
  }

  return capturedHook;
}

describe('createRequestCounterInstrumentation', () => {
  const instrumentationService = mock<InstrumentationService>();
  const appContainer = mock<AppContainerProvider>();
  const context = new RouterContextProvider();

  beforeEach(() => {
    vi.clearAllMocks();
    appContainer.get.calledWith(TYPES.InstrumentationService).mockReturnValue(instrumentationService);
    context.set(appContext, { appContainer, session: mock<Session>() });
  });

  it('records route status counter and duration histogram with bounded attributes', async () => {
    vi.mocked(matchRouteId).mockReturnValue('public/apply/$id/submit');
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1350);
    const requestHook = getRequestHook();

    await requestHook(
      async () =>
        await Promise.resolve({
          statusCode: 200,
          meta: { url: new URL('https://example.test/en/apply/secret-id/submit'), pattern: '/:lang/apply/:id/submit' },
        }),
      { request: new Request('https://example.test/en/apply/secret-id/submit', { method: 'POST' }), context },
    );
    nowSpy.mockRestore();

    expect(instrumentationService.countHttpStatus).toHaveBeenCalledExactlyOnceWith('public.apply._id.submit.posts', 200);
    expect(instrumentationService.recordHistogram).toHaveBeenCalledExactlyOnceWith(
      'cdcp.http.server.route.duration',
      0.35,
      {
        'cdcp.route.id': 'public/apply/$id/submit',
        'http.request.method': 'POST',
        'http.response.status_code': 200,
      },
      expect.objectContaining({ unit: 's', advice: { explicitBucketBoundaries: expect.arrayContaining([0.005, 1, 10, 30]) } }),
    );
  });

  it('sets error.type only for 5xx responses and normalizes unrecognized HTTP methods', async () => {
    vi.mocked(matchRouteId).mockReturnValue('public/status/index');
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(300).mockReturnValueOnce(400).mockReturnValueOnce(650);
    const requestHook = getRequestHook();

    await requestHook(
      async () =>
        await Promise.resolve({
          statusCode: 400,
          meta: { url: new URL('https://example.test/en/status'), pattern: '/:lang/status' },
        }),
      { request: new Request('https://example.test/en/status', { method: 'GET' }), context },
    );

    await requestHook(
      async () =>
        await Promise.resolve({
          statusCode: 503,
          meta: { url: new URL('https://example.test/en/status'), pattern: '/:lang/status' },
        }),
      { request: { method: 'CUSTOM-VERB', url: 'https://example.test/en/status', headers: new Headers() } as unknown as Request, context },
    );
    nowSpy.mockRestore();

    expect(instrumentationService.recordHistogram).toHaveBeenNthCalledWith(
      1,
      'cdcp.http.server.route.duration',
      0.2,
      {
        'cdcp.route.id': 'public/status/index',
        'http.request.method': 'GET',
        'http.response.status_code': 400,
      },
      expect.objectContaining({ unit: 's' }),
    );
    expect(instrumentationService.recordHistogram).toHaveBeenNthCalledWith(
      2,
      'cdcp.http.server.route.duration',
      0.25,
      {
        'cdcp.route.id': 'public/status/index',
        'http.request.method': '_OTHER',
        'http.response.status_code': 503,
        'error.type': '503',
      },
      expect.objectContaining({ unit: 's' }),
    );
  });

  it('skips metrics when route metadata is absent or route is ignored', async () => {
    vi.mocked(matchRouteId).mockReturnValue('routes/catchall');
    const requestHook = getRequestHook();

    await requestHook(async () => await Promise.resolve({ statusCode: 404 }), {
      request: new Request('https://example.test/missing'),
      context,
    });

    await requestHook(
      async () =>
        await Promise.resolve({
          statusCode: 404,
          meta: { url: new URL('https://example.test/missing'), pattern: '/*' },
        }),
      { request: new Request('https://example.test/missing'), context },
    );

    expect(instrumentationService.countHttpStatus).not.toHaveBeenCalled();
    expect(instrumentationService.recordHistogram).not.toHaveBeenCalled();
  });

  it('normalizes colon-prefixed dynamic segments in route IDs to valid OTel metric names', async () => {
    vi.mocked(matchRouteId).mockReturnValue('protected/profile/dental-benefits/:childId/edit');
    const requestHook = getRequestHook();

    await requestHook(
      async () =>
        await Promise.resolve({
          statusCode: 200,
          meta: {
            url: new URL('https://example.test/en/protected/profile/dental-benefits/child-1/edit'),
            pattern: '/:lang/protected/profile/dental-benefits/:childId/edit',
          },
        }),
      { request: new Request('https://example.test/en/protected/profile/dental-benefits/child-1/edit', { method: 'GET' }), context },
    );

    expect(instrumentationService.countHttpStatus).toHaveBeenCalledExactlyOnceWith('protected.profile.dental-benefits._childId.edit.gets', 200);
  });
});
