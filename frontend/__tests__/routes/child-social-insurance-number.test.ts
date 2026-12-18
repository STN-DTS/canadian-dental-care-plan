import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { meta } from '~/routes/protected/application/spokes/child-social-insurance-number';

describe('protected child social insurance number meta', () => {
  it('uses dcTermsTitle for dcterms.title so the child name is omitted from Adobe Analytics metadata', () => {
    const title = "Alex's Social Insurance Number - Canadian Dental Care Plan - Canada.ca";
    const dcTermsTitle = "Child 1's Social Insurance Number - Canadian Dental Care Plan - Canada.ca";

    const parentMatch = mock<NonNullable<Parameters<typeof meta>[0]['matches'][0]>>({
      meta: [{ name: 'dcterms.accessRights', content: '1' }],
    });
    const metaArgs = mock<Parameters<typeof meta>[0]>();
    metaArgs.loaderData = {
      meta: { title, dcTermsTitle },
    } as unknown as Parameters<typeof meta>[0]['loaderData'];
    metaArgs.matches = [parentMatch] as unknown as Parameters<typeof meta>[0]['matches'];

    const descriptors = meta(metaArgs);

    expect(descriptors).toMatchObject([{ title }, { property: 'og:title', content: title }, { property: 'dcterms.title', content: dcTermsTitle }, { name: 'dcterms.accessRights', content: '1' }]);
  });
});
