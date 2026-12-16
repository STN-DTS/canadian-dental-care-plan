export function UploadMetadata({ date, t }: { date: string; t: (key: string) => string }) {
  return (
    <dl>
      <dt>{t('uploadedOn')}: </dt>
      <dd>{date}</dd>
    </dl>
  );
}

export const enLocale = {
  uploadedOn: 'Uploaded on',
};

export const frLocale = {
  uploadedOn: 'Téléversé le',
};
