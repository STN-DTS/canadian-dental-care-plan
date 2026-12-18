import { useEffect, useRef } from 'react';

interface Props {
  actionData?: { success: boolean; submittedMethodId?: string };
  preferredMethods: ReadonlyArray<{ id: string; code: string; nameEn: string }>;
}

export default function CommunicationPreferencesForm({ actionData, preferredMethods }: Props) {
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!actionData?.success) {
      return;
    }
    // TODO: push Adobe Analytics formSubmit event for preferredMethod selection via ~/utils/adobe-analytics.client
  }, [actionData]);

  return (
    <form ref={formRef} method="post">
      {preferredMethods.map((method) => (
        <label key={method.id}>
          <input type="radio" name="preferredMethod" value={method.id} defaultChecked={actionData?.submittedMethodId === method.id} />
          {method.nameEn}
        </label>
      ))}
      <input type="email" name="emailAddress" />
      <button type="submit">Save</button>
    </form>
  );
}
