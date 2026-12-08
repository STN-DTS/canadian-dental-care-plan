import type { I18nRoute } from '~/routes/routes';

export const routes = [
  {
    file: 'routes/public/layout.tsx',
    children: [
      {
        file: 'routes/public/application/base-layout.tsx',
        children: [
          {
            id: 'public/application/index',
            file: 'routes/public/application/index.tsx',
            paths: { en: '/:lang/application', fr: '/:lang/demande' },
          },

          {
            file: 'routes/public/application/layout.tsx',
            children: [
              {
                id: 'public/application/$id/eligibility-requirements',
                file: 'routes/public/application/entry/eligibility-requirements.tsx',
                paths: { en: '/:lang/application/:id/eligibility-requirements', fr: '/:lang/demande/:id/criteres-admissibilite' },
              },
              {
                id: 'public/application/$id/your-application',
                file: 'routes/public/application/entry/your-application.tsx',
                paths: { en: '/:lang/application/:id/your-application', fr: '/:lang/demande/:id/votre-demande' },
              },
              {
                id: 'public/application/$id/intake-adult/marital-status',
                file: 'routes/public/application/intake-adult/marital-status.tsx',
                paths: { en: '/:lang/application/:id/intake/adult/marital-status', fr: '/:lang/demande/:id/admission/adulte/etat-civil' },
              },
              {
                id: 'public/application/$id/intake-adult/dental-insurance',
                file: 'routes/public/application/intake-adult/dental-insurance.tsx',
                paths: { en: '/:lang/application/:id/intake/adult/dental-insurance', fr: '/:lang/demande/:id/admission/adulte/assurance-dentaire' },
              },
              {
                id: 'public/application/$id/intake-adult/contact-information',
                file: 'routes/public/application/intake-adult/contact-information.tsx',
                paths: { en: '/:lang/application/:id/intake/adult/contact-information', fr: '/:lang/demande/:id/admission/adulte/coordonnees' },
              },
              {
                id: 'public/application/$id/intake-adult/submit',
                file: 'routes/public/application/intake-adult/submit.tsx',
                paths: { en: '/:lang/application/:id/intake/adult/submit', fr: '/:lang/demande/:id/admission/adulte/soumettre' },
              },
              {
                id: 'public/application/$id/intake-adult/exit-application',
                file: 'routes/public/application/intake-adult/exit-application.tsx',
                paths: { en: '/:lang/application/:id/intake/adult/exit-application', fr: '/:lang/demande/:id/admission/adulte/quitter-demande' },
              },
              {
                id: 'public/application/$id/intake-adult/confirmation',
                file: 'routes/public/application/intake-adult/confirmation.tsx',
                paths: { en: '/:lang/application/:id/intake/adult/confirmation', fr: '/:lang/demande/:id/admission/adulte/confirmation' },
              },
              {
                id: 'public/application/$id/intake-children/parent-or-guardian',
                file: 'routes/public/application/intake-children/parent-or-guardian.tsx',
                paths: { en: '/:lang/application/:id/intake/children/parent-or-guardian', fr: '/:lang/demande/:id/admission/enfants/parent-ou-tuteur' },
              },
              {
                id: 'public/application/$id/intake-children/submit',
                file: 'routes/public/application/intake-children/submit.tsx',
                paths: { en: '/:lang/application/:id/intake/children/submit', fr: '/:lang/demande/:id/admission/enfants/soumettre' },
              },
              {
                id: 'public/application/$id/intake-children/exit-application',
                file: 'routes/public/application/intake-children/exit-application.tsx',
                paths: { en: '/:lang/application/:id/intake/children/exit-application', fr: '/:lang/demande/:id/admission/enfants/quitter-demande' },
              },
              {
                id: 'public/application/$id/intake-children/confirmation',
                file: 'routes/public/application/intake-children/confirmation.tsx',
                paths: { en: '/:lang/application/:id/intake/children/confirmation', fr: '/:lang/demande/:id/admission/enfants/confirmation' },
              },
              {
                id: 'public/application/$id/intake-children/childrens-application',
                file: 'routes/public/application/intake-children/childrens-application.tsx',
                paths: { en: '/:lang/application/:id/intake/children/childrens-application', fr: '/:lang/demande/:id/admission/enfants/demande-enfants' },
              },
              {
                id: 'public/application/$id/intake-family/marital-status',
                file: 'routes/public/application/intake-family/marital-status.tsx',
                paths: { en: '/:lang/application/:id/intake/family/marital-status', fr: '/:lang/demande/:id/admission/famille/etat-civil' },
              },
              {
                id: 'public/application/$id/intake-family/contact-information',
                file: 'routes/public/application/intake-family/contact-information.tsx',
                paths: { en: '/:lang/application/:id/intake/family/contact-information', fr: '/:lang/demande/:id/admission/famille/coordonnees' },
              },
              {
                id: 'public/application/$id/intake-family/dental-insurance',
                file: 'routes/public/application/intake-family/dental-insurance.tsx',
                paths: { en: '/:lang/application/:id/intake/family/dental-insurance', fr: '/:lang/demande/:id/admission/famille/assurance-dentaire' },
              },
              {
                id: 'public/application/$id/intake-family/childrens-application',
                file: 'routes/public/application/intake-family/childrens-application.tsx',
                paths: { en: '/:lang/application/:id/intake/family/childrens-application', fr: '/:lang/demande/:id/admission/famille/demande-enfants' },
              },
              {
                id: 'public/application/$id/intake-family/confirmation',
                file: 'routes/public/application/intake-family/confirmation.tsx',
                paths: { en: '/:lang/application/:id/intake/family/confirmation', fr: '/:lang/demande/:id/admission/famille/confirmation' },
              },
              {
                id: 'public/application/$id/intake-family/submit',
                file: 'routes/public/application/intake-family/submit.tsx',
                paths: { en: '/:lang/application/:id/intake/family/submit', fr: '/:lang/demande/:id/admission/famille/soumettre' },
              },
              {
                id: 'public/application/$id/intake-family/exit-application',
                file: 'routes/public/application/intake-family/exit-application.tsx',
                paths: { en: '/:lang/application/:id/intake/family/exit-application', fr: '/:lang/demande/:id/admission/famille/quitter-demande' },
              },
              {
                id: 'public/application/$id/renewal-adult/marital-status',
                file: 'routes/public/application/renewal-adult/marital-status.tsx',
                paths: { en: '/:lang/application/:id/renewal/adult/marital-status', fr: '/:lang/demande/:id/renouvellement/adulte/etat-civil' },
              },
              {
                id: 'public/application/$id/renewal-adult/dental-insurance',
                file: 'routes/public/application/renewal-adult/dental-insurance.tsx',
                paths: { en: '/:lang/application/:id/renewal/adult/dental-insurance', fr: '/:lang/demande/:id/renouvellement/adulte/assurance-dentaire' },
              },
              {
                id: 'public/application/$id/renewal-adult/contact-information',
                file: 'routes/public/application/renewal-adult/contact-information.tsx',
                paths: { en: '/:lang/application/:id/renewal/adult/contact-information', fr: '/:lang/demande/:id/renouvellement/adulte/coordonnees' },
              },
              {
                id: 'public/application/$id/renewal-adult/submit',
                file: 'routes/public/application/renewal-adult/submit.tsx',
                paths: { en: '/:lang/application/:id/renewal/adult/submit', fr: '/:lang/demande/:id/renouvellement/adulte/soumettre' },
              },
              {
                id: 'public/application/$id/renewal-adult/exit-application',
                file: 'routes/public/application/renewal-adult/exit-application.tsx',
                paths: { en: '/:lang/application/:id/renewal/adult/exit-application', fr: '/:lang/demande/:id/renouvellement/adulte/quitter-demande' },
              },
              {
                id: 'public/application/$id/renewal-adult/confirmation',
                file: 'routes/public/application/renewal-adult/confirmation.tsx',
                paths: { en: '/:lang/application/:id/renewal/adult/confirmation', fr: '/:lang/demande/:id/renouvellement/adulte/confirmation' },
              },
              {
                id: 'public/application/$id/renewal-children/parent-or-guardian',
                file: 'routes/public/application/renewal-children/parent-or-guardian.tsx',
                paths: { en: '/:lang/application/:id/renewal/children/parent-or-guardian', fr: '/:lang/demande/:id/renouvellement/enfants/parent-ou-tuteur' },
              },
              {
                id: 'public/application/$id/renewal-children/submit',
                file: 'routes/public/application/renewal-children/submit.tsx',
                paths: { en: '/:lang/application/:id/renewal/children/submit', fr: '/:lang/demande/:id/renouvellement/enfants/soumettre' },
              },
              {
                id: 'public/application/$id/renewal-children/exit-application',
                file: 'routes/public/application/renewal-children/exit-application.tsx',
                paths: { en: '/:lang/application/:id/renewal/children/exit-application', fr: '/:lang/demande/:id/renouvellement/enfants/quitter-demande' },
              },
              {
                id: 'public/application/$id/renewal-children/confirmation',
                file: 'routes/public/application/renewal-children/confirmation.tsx',
                paths: { en: '/:lang/application/:id/renewal/children/confirmation', fr: '/:lang/demande/:id/renouvellement/enfants/confirmation' },
              },
              {
                id: 'public/application/$id/renewal-children/childrens-application',
                file: 'routes/public/application/renewal-children/childrens-application.tsx',
                paths: { en: '/:lang/application/:id/renewal/children/childrens-application', fr: '/:lang/demande/:id/renouvellement/enfants/demande-enfants' },
              },
              {
                id: 'public/application/$id/renewal-family/marital-status',
                file: 'routes/public/application/renewal-family/marital-status.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/marital-status', fr: '/:lang/demande/:id/renouvellement/famille/etat-civil' },
              },
              {
                id: 'public/application/$id/renewal-family/contact-information',
                file: 'routes/public/application/renewal-family/contact-information.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/contact-information', fr: '/:lang/demande/:id/renouvellement/famille/coordonnees' },
              },
              {
                id: 'public/application/$id/renewal-family/dental-insurance',
                file: 'routes/public/application/renewal-family/dental-insurance.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/dental-insurance', fr: '/:lang/demande/:id/renouvellement/famille/assurance-dentaire' },
              },
              {
                id: 'public/application/$id/renewal-family/childrens-application',
                file: 'routes/public/application/renewal-family/childrens-application.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/childrens-application', fr: '/:lang/demande/:id/renouvellement/famille/demande-enfants' },
              },
              {
                id: 'public/application/$id/renewal-family/confirmation',
                file: 'routes/public/application/renewal-family/confirmation.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/confirmation', fr: '/:lang/demande/:id/renouvellement/famille/confirmation' },
              },
              {
                id: 'public/application/$id/renewal-family/submit',
                file: 'routes/public/application/renewal-family/submit.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/submit', fr: '/:lang/demande/:id/renouvellement/famille/soumettre' },
              },
              {
                id: 'public/application/$id/renewal-family/exit-application',
                file: 'routes/public/application/renewal-family/exit-application.tsx',
                paths: { en: '/:lang/application/:id/renewal/family/exit-application', fr: '/:lang/demande/:id/renouvellement/famille/quitter-demande' },
              },

              // spokes
              { id: 'public/application/$id/application-delegate', file: 'routes/public/application/spokes/application-delegate.tsx', paths: { en: '/:lang/application/:id/application-delegate', fr: '/:lang/demande/:id/delegue-demande' } },
              { id: 'public/application/$id/file-taxes', file: 'routes/public/application/spokes/file-taxes.tsx', paths: { en: '/:lang/application/:id/file-taxes', fr: '/:lang/demande/:id/produire-declaration-revenus' } },
              { id: 'public/application/$id/marital-status', file: 'routes/public/application/spokes/marital-status.tsx', paths: { en: '/:lang/application/:id/marital-status', fr: '/:lang/demande/:id/etat-civil' } },
              { id: 'public/application/$id/dental-insurance', file: 'routes/public/application/spokes/dental-insurance.tsx', paths: { en: '/:lang/application/:id/dental-insurance', fr: '/:lang/demande/:id/assurance-dentaire' } },
              {
                id: 'public/application/$id/new-or-returning-member',
                file: 'routes/public/application/spokes/new-or-returning-member.tsx',
                paths: { en: '/:lang/application/:id/new-or-returning-member', fr: '/:lang/demande/:id/membre-nouveau-ou-actuel' },
              },
              {
                id: 'public/application/$id/dental-insurance-exit-application',
                file: 'routes/public/application/spokes/dental-insurance-exit-application.tsx',
                paths: { en: '/:lang/application/:id/dental-insurance-exit-application', fr: '/:lang/demande/:id/quitter-demande-assurance-dentaire' },
              },
              { id: 'public/application/$id/tax-filing', file: 'routes/public/application/spokes/tax-filing.tsx', paths: { en: '/:lang/application/:id/tax-filing', fr: '/:lang/demande/:id/declaration-impot' } },
              { id: 'public/application/$id/terms-conditions', file: 'routes/public/application/spokes/terms-conditions.tsx', paths: { en: '/:lang/application/:id/terms-conditions', fr: '/:lang/demande/:id/conditions-utilisation' } },
              { id: 'public/application/$id/type-application', file: 'routes/public/application/spokes/type-application.tsx', paths: { en: '/:lang/application/:id/type-application', fr: '/:lang/demande/:id/type-demande' } },
              { id: 'public/application/$id/personal-information', file: 'routes/public/application/spokes/personal-information.tsx', paths: { en: '/:lang/application/:id/personal-information', fr: '/:lang/demande/:id/renseignements-personnels' } },
              {
                id: 'public/application/$id/federal-provincial-territorial-benefits',
                file: 'routes/public/application/spokes/federal-provincial-territorial-benefits.tsx',
                paths: { en: '/:lang/application/:id/federal-provincial-territorial-benefits', fr: '/:lang/demande/:id/prestations-dentaires-federales-provinciales-territoriales' },
              },
              { id: 'public/application/$id/living-independently', file: 'routes/public/application/spokes/living-independently.tsx', paths: { en: '/:lang/application/:id/living-independently', fr: '/:lang/demande/:id/vivre-maniere-independante' } },
              { id: 'public/application/$id/parent-or-guardian', file: 'routes/public/application/spokes/parent-or-guardian.tsx', paths: { en: '/:lang/application/:id/parent-or-guardian', fr: '/:lang/demande/:id/parent-ou-tuteur' } },
              { id: 'public/application/$id/phone-number', file: 'routes/public/application/spokes/phone-number.tsx', paths: { en: '/:lang/application/:id/phone-number', fr: '/:lang/demande/:id/numero-telephone' } },
              { id: 'public/application/$id/mailing-address', file: 'routes/public/application/spokes/mailing-address.tsx', paths: { en: '/:lang/application/:id/mailing-address', fr: '/:lang/demande/:id/adresse-postale' } },
              { id: 'public/application/$id/home-address', file: 'routes/public/application/spokes/home-address.tsx', paths: { en: '/:lang/application/:id/home-address', fr: '/:lang/demande/:id/adresse-domicile' } },
              {
                id: 'public/application/$id/communication-preferences',
                file: 'routes/public/application/spokes/communication-preferences.tsx',
                paths: { en: '/:lang/application/:id/communication-preferences', fr: '/:lang/demande/:id/preference-communication' },
              },
              { id: 'public/application/$id/email', file: 'routes/public/application/spokes/email.tsx', paths: { en: '/:lang/application/:id/email', fr: '/:lang/demande/:id/adresse-courriel' } },
              { id: 'public/application/$id/verify-email', file: 'routes/public/application/spokes/verify-email.tsx', paths: { en: '/:lang/application/:id/verify-email', fr: '/:lang/demande/:id/verifier-courriel' } },
              {
                id: 'public/application/$id/children/$childId/information',
                file: 'routes/public/application/spokes/child-information.tsx',
                paths: { en: '/:lang/application/:id/children/:childId/information', fr: '/:lang/demande/:id/enfant/:childId/information' },
              },
              {
                id: 'public/application/$id/children/$childId/parent-or-guardian',
                file: 'routes/public/application/spokes/child-parent-guardian.tsx',
                paths: { en: '/:lang/application/:id/children/:childId/parent-or-guardian', fr: '/:lang/demande/:id/enfant/:childId/parent-ou-tuteur' },
              },
              {
                id: 'public/application/$id/children/$childId/cannot-apply-child',
                file: 'routes/public/application/spokes/cannot-apply-child.tsx',
                paths: { en: '/:lang/application/:id/children/:childId/cannot-apply-child', fr: '/:lang/demande/:id/enfant/:childId/pas-demande-enfant' },
              },
              {
                id: 'public/application/$id/children/$childId/federal-provincial-territorial-benefits',
                file: 'routes/public/application/spokes/child-federal-provincial-territorial-benefits.tsx',
                paths: { en: '/:lang/application/:id/children/:childId/federal-provincial-territorial-benefits', fr: '/:lang/demande/:id/enfant/:childId/prestations-dentaires-federales-provinciales-territoriales' },
              },
              {
                id: 'public/application/$id/children/$childId/dental-insurance',
                file: 'routes/public/application/spokes/child-dental-insurance.tsx',
                paths: { en: '/:lang/application/:id/children/:childId/dental-insurance', fr: '/:lang/demande/:id/enfant/:childId/assurance-dentaire' },
              },
              {
                id: 'public/application/$id/renewal-submitted',
                file: 'routes/public/application/spokes/renewal-submitted.tsx',
                paths: { en: '/:lang/application/:id/renewal-submitted', fr: '/:lang/demande/:id/renouvellement-soumise' },
              },
            ],
          },
        ],
      },
      {
        file: 'routes/public/status/layout.tsx',
        children: [
          { id: 'public/status/index', file: 'routes/public/status/index.tsx', paths: { en: '/:lang/status', fr: '/:lang/etat' } },
          { id: 'public/status/myself', file: 'routes/public/status/myself.tsx', paths: { en: '/:lang/status/myself', fr: '/:lang/etat/moi-meme' } },
          { id: 'public/status/child', file: 'routes/public/status/child.tsx', paths: { en: '/:lang/status/child', fr: '/:lang/etat/enfant' } },
          { id: 'public/status/result', file: 'routes/public/status/result.tsx', paths: { en: '/:lang/status/result', fr: '/:lang/etat/resultat' } },
        ],
      },
      {
        id: 'public/unable-to-process-request',
        file: 'routes/public/unable-to-process-request.tsx',
        paths: { en: '/:lang/unable-to-process-request', fr: '/:lang/impossible-de-traiter-la-demande' },
      },
      {
        id: 'public/stub-login',
        file: 'routes/public/stub-login.tsx',
        paths: { en: '/:lang/stub-login', fr: '/:lang/connexion-simulee' },
      },
    ],
  },
] as const satisfies I18nRoute[];
