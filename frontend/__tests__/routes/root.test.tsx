import { describe, expect, it } from 'vitest';

import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import { correlationMiddleware } from '~/.server/middlewares/correlation';
import { middleware } from '~/root';

describe('root route middleware', () => {
  it('registers context storage before descendant route middleware', () => {
    expect(middleware).toEqual([contextStorageMiddleware, correlationMiddleware]);
  });
});
