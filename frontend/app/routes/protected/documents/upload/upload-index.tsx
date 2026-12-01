import { replace } from 'react-router';

import { getDocumentUploadFormUrl, startDocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import { generateId } from '~/utils/id-utils';

import type { Route } from './+types/upload-index';

/**
 * Loader function for initiating a new document upload and redirecting to
 * the upload form page that will perform a `history.replaceState`.
 */
export async function loader({ params }: Route.LoaderArgs) {
  const newUploadState = await startDocumentUploadState({ id: generateId() });
  return replace(getDocumentUploadFormUrl(newUploadState.id, params));
}
