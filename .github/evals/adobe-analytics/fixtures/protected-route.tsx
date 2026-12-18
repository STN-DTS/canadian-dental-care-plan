import { useErrorAlert } from '~/components/error-alert';
import { isValidId } from '~/utils/id-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';

// Route: /:lang/protected/documents/upload/:id
export const handle = {
  i18nPreloadNamespace: ['documents', 'gcweb'],
};

export function loader({ params }: { params: { lang: string; id: string } }) {
  if (!isValidId(params.id)) {
    throw new Response('Not found', { status: 404 });
  }

  return { applicantName: 'Alex Smith' };
}

export function meta({ loaderData }: { loaderData: { applicantName: string } }) {
  return getTitleMetaTags(`Upload documents for ${loaderData.applicantName}`);
}

export default function DocumentUploadRoute({ showInvalidFileError }: { showInvalidFileError: boolean }) {
  const { ErrorAlert } = useErrorAlert(showInvalidFileError);

  return (
    <>
      <ErrorAlert>Invalid file format</ErrorAlert>
      <form method="post">
        <button type="submit">Submit documents</button>
      </form>
    </>
  );
}
