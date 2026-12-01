import { Trans, useTranslation } from 'react-i18next';

import { AUDIT_EVENT_PAGE_VIEW_DOCUMENTS } from '~/.server/audit/audit-event-ids';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { AppPageTitle } from '~/components/app-page-title';
import { ButtonLink } from '~/components/buttons';
import { DateTimeDisplay } from '~/components/date-time-display';
import { InlineLink } from '~/components/inline-link';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/table';
import { pageIds } from '~/page-ids';
import { getHints } from '~/utils/client-hints';
import { parseDateTimeString, toLocaleDateString, toLocaleString } from '~/utils/date-utils';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';

import type { Route } from './+types/index';
import { getEvidentiaryDocuments } from './evidentiary-documents-context.server';
import { evidentiaryDocumentsMiddleware } from './evidentiary-documents-middleware.server';

export const middleware: Route.MiddlewareFunction[] = [evidentiaryDocumentsMiddleware];

export const handle = {
  i18nPreloadNamespace: ['documents', 'gcweb'],
  pageIdentifier: pageIds.protected.documents.index,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, request, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const locale = getLocale(url);

  const evidentiaryDocumentDtoMapper = appContainer.get(TYPES.EvidentiaryDocumentDtoMapper);
  const recordSourceService = appContainer.get(TYPES.RecordSourceService);
  const evidentiaryDocuments = evidentiaryDocumentDtoMapper.mapEvidentiaryDocumentDtosToEvidentiaryDocumentLocalizedDtos(getEvidentiaryDocuments(context), locale);
  const localizedRecordSources = recordSourceService.listLocalizedRecordSources(locale);
  const recordSourceMap = new Map(localizedRecordSources.map(({ id, name }) => [id, name]));

  const t = await getFixedT(url, ['documents', 'gcweb']);
  const meta = {
    title: t(($) => $.meta.title.mscaTemplate, { ns: 'gcweb', title: t(($) => $.index.pageTitle) }),
  };
  const { SCCH_BASE_URI, RECORD_SOURCE_API, RECORD_SOURCE_MSCA } = appContainer.get(TYPES.ClientConfig);
  const { timeZone } = getHints(request);

  appContainer.get(TYPES.AuditService).createAudit(AUDIT_EVENT_PAGE_VIEW_DOCUMENTS);

  return {
    meta,
    documents: evidentiaryDocuments.map((document) => {
      const mscaUploadDate = parseDateTimeString(document.mscaUploadDate);
      const recordSourceId = document.recordSource?.toString();
      const serviceName = recordSourceId ? recordSourceMap.get(recordSourceId) : undefined;

      const uploadMethod = (() => {
        if (!recordSourceId) {
          return t(($) => $.index.uploadMethodUnknown);
        }

        if (!serviceName) {
          return t(($) => $.index.uploadMethodUnknown);
        }

        if (recordSourceId === RECORD_SOURCE_API) {
          return t(($) => $.index.uploadMethodOverrides.api, { defaultValue: serviceName });
        }

        if (recordSourceId === RECORD_SOURCE_MSCA) {
          return t(($) => $.index.uploadMethodOverrides.msca, { defaultValue: serviceName });
        }

        return serviceName;
      })();

      return {
        id: document.id,
        fileName: document.fileName,
        documentType: document.documentType,
        uploadMethod,
        mscaUploadIsoTimestamp: mscaUploadDate.toString(),
        mscaUploadDateDisplay: toLocaleDateString(mscaUploadDate, locale, { timeZone }),
        mscaUploadDateTooltip: toLocaleString(mscaUploadDate, locale, { timeZone }),
      };
    }),
    SCCH_BASE_URI,
  };
}

export default function DocumentsIndex({ loaderData, params }: Route.ComponentProps) {
  const { t } = useTranslation(['documents', 'gcweb']);
  const { documents, SCCH_BASE_URI } = loaderData;
  const hasDocuments = documents.length > 0;

  return (
    <>
      <AppPageTitle>{t(($) => $.index.pageTitle)}</AppPageTitle>
      <div className="space-y-8">
        <div className="space-y-4">
          <p>{hasDocuments ? t(($) => $.index.hasDocuments) : t(($) => $.index.noDocuments)}</p>
          {hasDocuments && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(($) => $.index.tableHeaders.fileName)}</TableHead>
                  <TableHead>{t(($) => $.index.tableHeaders.typeOfDocument)}</TableHead>
                  <TableHead>{t(($) => $.index.tableHeaders.submittedBy)}</TableHead>
                  <TableHead>{t(($) => $.index.tableHeaders.dateReceived)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {documents.map((document) => (
                  <TableRow key={document.id} className="odd:bg-white even:bg-gray-50">
                    <TableCell className="max-w-50 break-all">{document.fileName}</TableCell>
                    <TableCell>{document.documentType.name}</TableCell>
                    <TableCell>{document.uploadMethod}</TableCell>
                    <TableCell className="text-nowrap">
                      <DateTimeDisplay isoTimestamp={document.mscaUploadIsoTimestamp} tooltipText={document.mscaUploadDateTooltip}>
                        {document.mscaUploadDateDisplay}
                      </DateTimeDisplay>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
        {!hasDocuments && (
          <div className="space-y-4">
            <h2 className="font-lato text-2xl font-bold">{t(($) => $.index.whatYouCanDoHeading)}</h2>
            <p>
              <Trans
                ns="documents"
                i18nKey={($) => $.index.whatYouCanDo}
                components={{ uploadLink: <InlineLink routeId="protected/documents/upload/upload-index" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Applicant Documents-Protected:Upload documents - Submitted documents click" /> }}
              />
            </p>
          </div>
        )}
        {hasDocuments && (
          <div>
            <ButtonLink id="upload-button" routeId="protected/documents/upload/upload-index" params={params} variant="primary" data-gc-analytics-customclick="ESDC-EDSC:CDCP Applicant Documents-Protected:Upload documents - Submitted documents click">
              {t(($) => $.index.uploadDocuments)}
            </ButtonLink>
          </div>
        )}
        <div>
          <ButtonLink
            id="back-button"
            variant="secondary"
            to={t(($) => $.header.menuDashboardHref, {
              baseUri: SCCH_BASE_URI,
              ns: 'gcweb',
            })}
            data-gc-analytics-customclick="ESDC-EDSC:CDCP Applicant Documents-Protected:Return to dashboard - Submitted documents click"
          >
            {t(($) => $.index.returnDashboard)}
          </ButtonLink>
        </div>
      </div>
    </>
  );
}
