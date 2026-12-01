import type { RouterContextProvider } from 'react-router';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AuditService } from '~/.server/audit/audit-service';
import type { ClientConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { LetterDto } from '~/.server/domain/dtos';
import type { LetterTypeService } from '~/.server/domain/services';
import type { Session } from '~/.server/web/session';
import { loader } from '~/routes/protected/letters/index';
import { lettersContext } from '~/routes/protected/letters/letters-context.server';

vi.mock(import('~/.server/utils/locale-utils'));

const letters: ReadonlyArray<LetterDto> = [
  { id: '1', date: '2024-12-25', letterTypeId: 'ACC' },
  { id: '2', date: '2004-02-29', letterTypeId: 'DEN' },
  { id: '3', date: '2004-02-29', letterTypeId: 'DEN' },
];

function createLoaderMocks() {
  const mockSession = mock<Session>();
  const mockAppContainer = mock<AppContainerProvider>();
  mockAppContainer.get.calledWith(TYPES.ClientConfig).mockReturnValue({
    SCCH_BASE_URI: 'https://api.example.com',
  } satisfies Partial<ClientConfig>);
  mockAppContainer.get.calledWith(TYPES.AuditService).mockReturnValue({
    createAudit: vi.fn(),
  } satisfies Partial<AuditService>);
  mockAppContainer.get.calledWith(TYPES.LetterTypeService).mockReturnValue({
    listLetterTypes: async () =>
      await Promise.resolve([
        { id: 'ACC', nameEn: 'Accepted', nameFr: '(FR) Accepted' },
        { id: 'DEN', nameEn: 'Denied', nameFr: '(FR) Denied' },
      ]),
  } satisfies Partial<LetterTypeService>);

  const mockRouterContext = mock<Readonly<RouterContextProvider>>();
  mockRouterContext.get.calledWith(appContext).mockReturnValueOnce({
    appContainer: mockAppContainer,
    session: mockSession,
  });
  mockRouterContext.get.calledWith(lettersContext).mockReturnValueOnce(letters);

  return { mockRouterContext };
}

describe('Letters Page', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('loader()', () => {
    it('should return letters sorted descending by default', async () => {
      const { mockRouterContext } = createLoaderMocks();

      const response = await loader({
        request: new Request('http://localhost/letters?sort=desc'),
        context: mockRouterContext,
        params: { lang: 'en' },
        pattern: '',
        url: new URL('http://localhost/letters?sort=desc'),
      });

      expect(response.letters).toHaveLength(3);
      expect(response.letters[0]?.id).toEqual('1');
      expect(response.letters[2]?.id).toEqual('3');
      expect(response.letters[2]?.letterTypeId).toEqual('DEN');
      expect(response.letters[1]?.date).toBeDefined();
      expect(response.letters[2]?.date).toBeDefined();
    });

    it('should sort letters ascending when sort=asc', async () => {
      const { mockRouterContext } = createLoaderMocks();

      const response = await loader({
        request: new Request('http://localhost/letters?sort=asc'),
        context: mockRouterContext,
        params: { lang: 'en' },
        pattern: '',
        url: new URL('http://localhost/letters?sort=asc'),
      });

      expect(response.letters.map(({ id }) => id)).toEqual(['2', '3', '1']);
    });
  });

  it('retrieves letter types', async () => {
    const { mockRouterContext } = createLoaderMocks();

    const response = await loader({
      request: new Request('http://localhost/letters'),
      context: mockRouterContext,
      params: { lang: 'en' },
      pattern: '',
      url: new URL('http://localhost/letters'),
    });

    expect(response.letterTypes).toContainEqual({ id: 'DEN', nameEn: 'Denied', nameFr: '(FR) Denied' });
    expect(response.letterTypes).toContainEqual({ id: 'ACC', nameEn: 'Accepted', nameFr: '(FR) Accepted' });
  });
});
