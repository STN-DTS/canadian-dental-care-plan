import { data } from 'react-router';

import { create } from 'content-disposition';
import { Buffer } from 'node:buffer';

import { AUDIT_EVENT_DOWNLOAD_LETTER } from '~/.server/audit/audit-event-ids';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getLocale } from '~/.server/utils/locale-utils';

import type { Route } from './+types/$id.download';
import { getLetters } from './letters-context.server';

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);

  if (!params.id) {
    throw data(null, { status: 400 });
  }

  const letters = getLetters(context);
  const letter = letters.find((letter) => letter.id === params.id);

  if (!letter) {
    throw data(null, { status: 404 });
  }

  const locale = getLocale(url);
  const letterType = await appContainer.get(TYPES.LetterTypeService).getLocalizedLetterTypeById(letter.letterTypeId, locale);
  const documentName = `${letterType.name}.pdf`;

  const pdfBytes = await appContainer.get(TYPES.LetterService).getPdfByLetterId({ letterId: params.id });

  appContainer.get(TYPES.AuditService).createAudit(AUDIT_EVENT_DOWNLOAD_LETTER);

  const decodedPdfBytes = Buffer.from(pdfBytes, 'base64');
  return new Response(decodedPdfBytes, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': decodedPdfBytes.length.toString(),
      'Content-Disposition': create(documentName, { type: 'inline' }),
    },
  });
}
