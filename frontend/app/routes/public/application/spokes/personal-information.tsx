import { data, redirect, useFetcher } from 'react-router';

import { invariant } from '@dts-stn/invariant';
import { Trans, useTranslation } from 'react-i18next';
import * as z from 'zod';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import { isSinReserved } from '~/.server/routes/helpers/base-application-route-helpers';
import type { PublicApplicationApplicantInformationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getContextualAgeCategoryFromDate, getPublicApplicationState, getPublicChildrenSins, getPublicPartnerSin, savePublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { transformFlattenedError } from '~/.server/utils/zod-utils';
import { AppPageTitle } from '~/components/app-page-title';
import { ButtonLink } from '~/components/buttons';
import { Collapsible } from '~/components/collapsible';
import { CsrfTokenInput } from '~/components/csrf-token-input';
import { DatePickerField } from '~/components/date-picker-field';
import { DateTimeDisplay } from '~/components/date-time-display';
import { useErrorAlert } from '~/components/error-alert';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { InlineLink } from '~/components/inline-link';
import { InputPatternField } from '~/components/input-pattern-field';
import { InputSanitizeField } from '~/components/input-sanitize-field';
import { LoadingButton } from '~/components/loading-button';
import { useFetcherSubmissionState } from '~/hooks';
import { pageIds } from '~/page-ids';
import { isValidClientNumberRenewal, renewalCodeInputPatternFormat } from '~/utils/application-code-utils';
import { extractDateParts, getAgeFromDate, isPastDate, isValidDateString, parseDateTimeString, toLocaleDateString, toLocaleString } from '~/utils/date-utils';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getPathById } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';
import { isValidSin, sinInputPatternFormat } from '~/utils/sin-utils';
import { extractDigits, hasDigits, isAllValidInputCharacters } from '~/utils/string-utils';

import type { Route } from './+types/personal-information';

export const handle = {
  pageIdentifier: pageIds.public.application.spokes.personalInformation,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const state = await getPublicApplicationState({ params });
  const t = await getFixedT(url, ['applicationSpokes', 'gcweb']);

  const meta = {
    title: t(($) => $.meta.title.template, { ns: 'gcweb', title: t(($) => $.personalInformation.pageTitle) }),
  };
  return {
    state: state.applicantInformation,
    applicationContext: state.context,
    isRenewalContext: state.context === 'renewal',
    meta,
  };
}

export async function action({ context, params, request, url }: Route.ActionArgs) {
  const { appContainer } = context.get(appContext);
  const formData = await request.formData();

  const state = await getPublicApplicationState({ params });
  const t = await getFixedT(url, 'applicationSpokes');
  const locale = getLocale(url);
  const { RENEWAL_PERIOD_END_DATE, TIME_ZONE } = appContainer.get(TYPES.ServerConfig);

  const applicantInformationSchema = z
    .object({
      memberId: z
        .string()
        .trim()
        .min(
          1,
          t(($) => $.personalInformation.errorMessage.memberIdRequired),
        )
        .refine(
          isValidClientNumberRenewal,
          t(($) => $.personalInformation.errorMessage.memberIdValid),
        )
        .transform((code) => extractDigits(code))
        .optional(),
      socialInsuranceNumber: z
        .string()
        .trim()
        .min(
          1,
          t(($) => $.personalInformation.errorMessage.sinRequired),
        )
        .superRefine((sin, ctx) => {
          if (!isValidSin(sin)) {
            ctx.addIssue({ code: 'custom', message: t(($) => $.personalInformation.errorMessage.sinValid) });
            return;
          }

          if (isSinReserved(sin, [getPublicPartnerSin(state), ...getPublicChildrenSins(state)])) {
            ctx.addIssue({ code: 'custom', message: t(($) => $.personalInformation.errorMessage.sinUnique) });
          }
        }),
      firstName: z
        .string()
        .trim()
        .min(
          1,
          t(($) => $.personalInformation.errorMessage.firstNameRequired),
        )
        .max(100)
        .refine(
          isAllValidInputCharacters,
          t(($) => $.personalInformation.errorMessage.charactersValid),
        )
        .refine(
          (firstName) => !hasDigits(firstName),
          t(($) => $.personalInformation.errorMessage.firstNameNoDigits),
        ),
      lastName: z
        .string()
        .trim()
        .min(
          1,
          t(($) => $.personalInformation.errorMessage.lastNameRequired),
        )
        .max(100)
        .refine(
          isAllValidInputCharacters,
          t(($) => $.personalInformation.errorMessage.charactersValid),
        )
        .refine(
          (lastName) => !hasDigits(lastName),
          t(($) => $.personalInformation.errorMessage.lastNameNoDigits),
        ),
      dateOfBirthYear: z.number({
        error: (issue) => (issue.input === undefined ? t(($) => $.personalInformation.errorMessage.dateOfBirthYearRequired) : t(($) => $.personalInformation.errorMessage.dateOfBirthYearNumber)),
      }),
      dateOfBirthMonth: z.number({
        error: (issue) => (issue.input === undefined ? t(($) => $.personalInformation.errorMessage.dateOfBirthMonthRequired) : undefined),
      }),
      dateOfBirthDay: z.number({
        error: (issue) => (issue.input === undefined ? t(($) => $.personalInformation.errorMessage.dateOfBirthDayRequired) : t(($) => $.personalInformation.errorMessage.dateOfBirthDayNumber)),
      }),
      dateOfBirth: z.string(),
    })

    .superRefine((val, ctx) => {
      const dateOfBirthParts = extractDateParts(`${val.dateOfBirthYear}-${val.dateOfBirthMonth}-${val.dateOfBirthDay}`);
      const dateOfBirth = `${dateOfBirthParts.year}-${dateOfBirthParts.month}-${dateOfBirthParts.day}`;

      const parsedDateOfBirth = isValidDateString(dateOfBirth);

      if (!parsedDateOfBirth.valid) {
        ctx.addIssue({
          code: 'custom',
          message: t(($) => $.personalInformation.errorMessage.dateOfBirthValid),
          path: ['dateOfBirth'],
        });
      } else if (!isPastDate(parsedDateOfBirth.date)) {
        ctx.addIssue({
          code: 'custom',
          message: t(($) => $.personalInformation.errorMessage.dateOfBirthIsPast),
          path: ['dateOfBirth'],
        });
      } else if (getAgeFromDate(parsedDateOfBirth.date) > 150) {
        ctx.addIssue({
          code: 'custom',
          message: t(($) => $.personalInformation.errorMessage.dateOfBirthIsPastValid),
          path: ['dateOfBirth'],
        });
      }
    })
    .transform((val) => {
      // At this point the year, month and day should have been validated as positive integer
      const dateOfBirthParts = extractDateParts(`${val.dateOfBirthYear}-${val.dateOfBirthMonth}-${val.dateOfBirthDay}`);
      return { ...val, dateOfBirth: `${dateOfBirthParts.year}-${dateOfBirthParts.month}-${dateOfBirthParts.day}` };
    }) satisfies z.ZodType<PublicApplicationApplicantInformationState>;

  const parsedDataResult = applicantInformationSchema.safeParse({
    memberId: formData.get('memberId')?.toString(),
    socialInsuranceNumber: String(formData.get('socialInsuranceNumber') ?? ''),
    firstName: String(formData.get('firstName') ?? ''),
    lastName: String(formData.get('lastName') ?? ''),
    dateOfBirthYear: formData.get('dateOfBirthYear') ? Number(formData.get('dateOfBirthYear')) : undefined,
    dateOfBirthMonth: formData.get('dateOfBirthMonth') ? Number(formData.get('dateOfBirthMonth')) : undefined,
    dateOfBirthDay: formData.get('dateOfBirthDay') ? Number(formData.get('dateOfBirthDay')) : undefined,
    dateOfBirth: '',
  });

  if (!parsedDataResult.success) {
    return data({ errors: transformFlattenedError(z.flattenError(parsedDataResult.error)) }, { status: 400 });
  }

  let clientApplication: ClientApplicationRenewalEligibleDto | undefined;

  // For renewal applications, use the provided member ID, first name, last name, date of birth and SIN to check if the
  // client is eligible for renewal and to retrieve the client's existing application information. This information will
  // be used to pre-populate the application and determine the next steps in the application flow. If the client is not
  // eligible for renewal, return an error status with the date when they can apply again (the day after the renewal
  // period end date)
  if (state.context === 'renewal') {
    invariant(parsedDataResult.data.memberId, 'Member ID must be defined for renewal applications');

    const clientApplicationRenewalEligibilityResult = await appContainer.get(TYPES.ClientApplicationRenewalEligibilityService).getClientApplicationRenewalEligibilityByBasicInfoAndSin({
      clientNumber: parsedDataResult.data.memberId,
      firstName: parsedDataResult.data.firstName,
      lastName: parsedDataResult.data.lastName,
      dateOfBirth: parsedDataResult.data.dateOfBirth,
      applicationYear: state.applicationYear,
      sin: parsedDataResult.data.socialInsuranceNumber,
    });

    if (clientApplicationRenewalEligibilityResult.result === 'INELIGIBLE-ALREADY-RENEWED') {
      throw redirect(getPathById('public/application/$id/renewal-submitted', params));
    }

    if (clientApplicationRenewalEligibilityResult.result !== 'ELIGIBLE') {
      const renewalPeriodEndDate = parseDateTimeString(RENEWAL_PERIOD_END_DATE);
      // Move one hour past the renewal period end, then normalize the timestamp to the start of that hour.
      const intakeStartDate = renewalPeriodEndDate.toZonedDateTimeISO('UTC').add({ hours: 1 }).round({ smallestUnit: 'hour', roundingMode: 'floor' }).toInstant();

      return {
        status: 'client-not-found',
        intakeStartIsoTimestamp: intakeStartDate.toString(),
        intakeStartDisplay: toLocaleDateString(intakeStartDate, locale, { timeZone: TIME_ZONE }),
        intakeStartTooltip: toLocaleString(intakeStartDate, locale, { timeZone: TIME_ZONE }),
      } as const;
    }

    clientApplication = clientApplicationRenewalEligibilityResult.clientApplication;
  }

  await savePublicApplicationState({
    params,
    state: {
      clientApplication,
      applicantInformation: {
        memberId: parsedDataResult.data.memberId,
        firstName: parsedDataResult.data.firstName,
        lastName: parsedDataResult.data.lastName,
        dateOfBirth: parsedDataResult.data.dateOfBirth,
        socialInsuranceNumber: parsedDataResult.data.socialInsuranceNumber,
      },
    },
  });

  const ageCategory = getContextualAgeCategoryFromDate(parsedDataResult.data.dateOfBirth, state.applicationYear);

  if (ageCategory === 'youth') {
    return redirect(getPathById('public/application/$id/living-independently', params));
  }

  if (ageCategory === 'children') {
    return redirect(getPathById('public/application/$id/parent-or-guardian', params));
  }

  return redirect(getPathById('public/application/$id/your-application', params));
}

export default function ApplicationPersonalInformation({ loaderData, params }: Route.ComponentProps) {
  const { t } = useTranslation(['applicationSpokes', 'application']);
  const { state, applicationContext, isRenewalContext } = loaderData;

  const fetcher = useFetcher<typeof action>();
  const { isSubmitting } = useFetcherSubmissionState(fetcher);
  const errors = typeof fetcher.data === 'object' && 'errors' in fetcher.data ? fetcher.data.errors : undefined;
  const fetcherDataWithStatus = typeof fetcher.data === 'object' && 'status' in fetcher.data ? fetcher.data : undefined;

  const { ErrorAlert } = useErrorAlert({
    showErrorAlert: fetcherDataWithStatus?.status === 'client-not-found',
    errorAlertId: 'client-not-found',
    analyticsArea: 'CDCP Online Application',
  });
  const contactServiceCanada = <InlineLink to={t(($) => $.termsConditions.links.serviceCanada)} className="external-link" newTabIndicator target="_blank" />;

  return (
    <>
      <AppPageTitle>{t(($) => $.personalInformation.pageTitle)}</AppPageTitle>
      <div className="max-w-prose">
        <ErrorAlert>
          <h2 className="mb-2 font-bold">{t(($) => $.personalInformation.errorMessage.alert.heading)}</h2>
          <p className="mb-2">{t(($) => $.personalInformation.errorMessage.alert.detail)}</p>
          {fetcherDataWithStatus?.intakeStartIsoTimestamp !== undefined && (
            <p className="mb-2">
              <Trans
                ns="applicationSpokes"
                i18nKey={($) => $.personalInformation.errorMessage.alert.applyDate}
                components={{
                  strong: <strong />,
                  startDate: (
                    <DateTimeDisplay isoTimestamp={fetcherDataWithStatus.intakeStartIsoTimestamp} tooltipText={fetcherDataWithStatus.intakeStartTooltip}>
                      {fetcherDataWithStatus.intakeStartDisplay}
                    </DateTimeDisplay>
                  ),
                }}
              />
            </p>
          )}
        </ErrorAlert>
        <ErrorSummaryProvider actionData={fetcher.data} analyticsArea="CDCP Online Application">
          <ErrorSummary />
          <p className="mb-4">{t(($) => $.personalInformation.formInstructionsSin, { context: applicationContext })}</p>
          <p className="mb-6">
            <Trans ns="applicationSpokes" i18nKey={($) => $.personalInformation.formInstructionsInfo} context={applicationContext} components={{ contactServiceCanada }} />
          </p>
          <p className="mb-4 italic">{t(($) => $.requiredLabel, { ns: 'application' })}</p>
          <fetcher.Form method="post" noValidate>
            <CsrfTokenInput />
            <div className="mb-8 space-y-6">
              {isRenewalContext && (
                <InputPatternField
                  id="member-id"
                  name="memberId"
                  label={t(($) => $.personalInformation.memberId)}
                  inputMode="numeric"
                  format={renewalCodeInputPatternFormat}
                  helpMessagePrimary={t(($) => $.personalInformation.helpMessage.memberId)}
                  helpMessagePrimaryClassName="text-black"
                  defaultValue={state?.memberId ?? ''}
                  errorMessage={errors?.memberId}
                  required
                />
              )}
              <div className="grid items-end gap-6 md:grid-cols-2">
                <InputSanitizeField
                  id="first-name"
                  name="firstName"
                  label={t(($) => $.personalInformation.firstName)}
                  className="w-full"
                  maxLength={100}
                  aria-describedby="name-instructions-content"
                  autoComplete="given-name"
                  defaultValue={state?.firstName ?? ''}
                  errorMessage={errors?.firstName}
                  required
                />
                <InputSanitizeField
                  id="last-name"
                  name="lastName"
                  label={t(($) => $.personalInformation.lastName)}
                  className="w-full"
                  maxLength={100}
                  aria-describedby="name-instructions-content"
                  autoComplete="family-name"
                  defaultValue={state?.lastName ?? ''}
                  errorMessage={errors?.lastName}
                  required
                />
              </div>
              <Collapsible id="name-instructions" summary={t(($) => $.personalInformation.singleLegalName)}>
                <p>
                  <Trans ns="applicationSpokes" i18nKey={($) => $.personalInformation.nameInstructions} />
                </p>
              </Collapsible>
              <DatePickerField
                id="date-of-birth"
                names={{ day: 'dateOfBirthDay', month: 'dateOfBirthMonth', year: 'dateOfBirthYear' }}
                defaultValue={state?.dateOfBirth ?? ''}
                legend={t(($) => $.personalInformation.dob)}
                errorMessages={{ all: errors?.dateOfBirth, year: errors?.dateOfBirthYear, month: errors?.dateOfBirthMonth, day: errors?.dateOfBirthDay }}
                required
              />
              <InputPatternField
                id="social-insurance-number"
                name="socialInsuranceNumber"
                format={sinInputPatternFormat}
                label={t(($) => $.personalInformation.sin)}
                inputMode="numeric"
                helpMessagePrimary={t(($) => $.personalInformation.helpMessage.sin)}
                helpMessagePrimaryClassName="text-black"
                defaultValue={state?.socialInsuranceNumber ?? ''}
                errorMessage={errors?.socialInsuranceNumber}
                required
              />
            </div>
            <div className="flex flex-row-reverse flex-wrap items-center justify-end gap-3">
              <LoadingButton id="save-button" variant="primary" loading={isSubmitting} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Spoke:Applicant information - Save click">
                {t(($) => $.personalInformation.saveBtn)}
              </LoadingButton>
              <ButtonLink
                id="back-button"
                variant="secondary"
                routeId={`public/application/$id/your-application`}
                params={params}
                disabled={isSubmitting}
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Spoke:Applicant information - Back click"
              >
                {t(($) => $.personalInformation.backBtn)}
              </ButtonLink>
            </div>
          </fetcher.Form>
        </ErrorSummaryProvider>
      </div>
    </>
  );
}
