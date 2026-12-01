import { describe, expect, it, vi } from 'vitest';

import { applicantMiddleware } from '~/.server/middlewares/applicant';
import { createFeatureMiddleware } from '~/.server/middlewares/feature';
import { lettersMiddleware } from '~/routes/protected/letters/letters-middleware.server';

vi.mock(import('~/.server/middlewares/applicant'));
vi.mock(import('~/.server/middlewares/feature'));
vi.mock(import('~/routes/protected/letters/letters-middleware.server'));

describe('letters layout middleware', () => {
  it('validates the feature, resolves the applicant, and resolves letters in order', async () => {
    const featureMiddleware = vi.fn();
    vi.mocked(createFeatureMiddleware).mockReturnValue(featureMiddleware);

    const { middleware } = await import('~/routes/protected/letters/layout');

    expect(vi.mocked(createFeatureMiddleware)).toHaveBeenCalledWith('view-letters');
    expect(middleware).toEqual([featureMiddleware, applicantMiddleware, lettersMiddleware]);
  });
});
