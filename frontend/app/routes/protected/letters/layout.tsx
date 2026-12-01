import { Outlet } from 'react-router';

import type { JSX } from 'react/jsx-runtime';

import { applicantMiddleware } from '~/.server/middlewares/applicant';
import { createFeatureMiddleware } from '~/.server/middlewares/feature';

import type { Route } from './+types/layout';
import { lettersMiddleware } from './letters-middleware.server';

/**
 * Protects letter routes with the view-letters feature flag, applicant resolution, and session-cached letters.
 * Middleware runs in declaration order, so feature validation precedes applicant resolution, which precedes letters resolution.
 */
export const middleware: Route.MiddlewareFunction[] = [createFeatureMiddleware('view-letters'), applicantMiddleware, lettersMiddleware];

export function LettersLayout(): JSX.Element {
  return <Outlet />;
}
