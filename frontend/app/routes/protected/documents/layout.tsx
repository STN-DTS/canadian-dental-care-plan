import { Outlet } from 'react-router';

import type { JSX } from 'react/jsx-runtime';

import { applicantMiddleware } from '~/.server/middlewares/applicant';
import { createFeatureMiddleware } from '~/.server/middlewares/feature';

import type { Route } from './+types/layout';

/**
 * Protects document routes with the document-upload feature flag and applicant resolution.
 * Middleware runs in declaration order, so feature validation precedes applicant resolution.
 */
export const middleware: Route.MiddlewareFunction[] = [createFeatureMiddleware('doc-upload'), applicantMiddleware];

export function DocumentsLayout(): JSX.Element {
  return <Outlet />;
}
