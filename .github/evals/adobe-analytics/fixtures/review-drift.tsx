import { nanoid } from 'nanoid';

declare const window: {
  adobeDataLayer?: { push?: (obj: Record<string, unknown>) => void };
};

export function createUploadRoutePath(lang: 'en' | 'fr') {
  return `/${lang}/protected/documents/upload/${nanoid()}`;
}

export function pushPreferencesSubmit(formName: string, methodCode: string) {
  try {
    window.adobeDataLayer?.push?.({
      event: 'formSubmit',
      form: { name: formName, list: `radio:preferred-method:${methodCode}` },
    });
  } catch (error) {
    console.warn('Failed to push analytics event', error);
  }
}

// Already-shipped button in protected profile
export function ProfileActions() {
  return (
    <div>
      <button data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Intake_Adult: Action click">Save profile</button>
    </div>
  );
}
