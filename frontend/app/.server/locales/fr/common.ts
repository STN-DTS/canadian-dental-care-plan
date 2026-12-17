const ns = {
  address: {
    countryChangedAnnouncement: "Le formulaire d'adresse a été mis à jour pour\u00A0: {{country}}.",
    provinceFieldRequiredAnnouncement: "Le champ province, territoire, état ou région est maintenant obligatoire.",
    provinceFieldNotRequiredAnnouncement: "Le champ province, territoire, état ou région n'est pas requis pour le pays sélectionné.",
    postalCodeRequiredAnnouncement: "Le champ code postal est maintenant obligatoire.",
    postalCodeOptionalAnnouncement: "Le champ code postal est maintenant facultatif.",
  },
  dialog: {
    addressSuggestion: {
      addressSelectionLegend: "Veuillez sélectionner une option d'adresse ci\u2011dessous\u00A0:",
      cancelButton: "Retour",
      description: "L'adresse fournie présente un problème. Sélectionnez l'adresse que vous souhaitez utiliser. Si vous habitez dans un appartement ou une chambre, assurez-vous d'inclure cette information.",
      enteredAddressOption: "Adresse saisie",
      header: "Confirmer votre adresse",
      suggestedAddressOption: "Adresse suggérée",
      useSelectedAddressButton: "Utiliser l'adresse sélectionnée",
    },
    addressInvalid: {
      closeButton: "Retour",
      description: "Nous n'avons pas pu confirmer votre adresse. Vérifiez-la de nouveau et assurez-vous <strong>d'inclure votre numéro d'appartement ou de chambre</strong>, s'il y a lieu.",
      important: "Il est important que votre adresse soit exacte. Si nous ne pouvons pas communiquer avec vous par la poste, vous pourriez subir des retards dans la réception de vos prestations.",
      enteredAddress: "Adresse saisie",
      header: "Adresse introuvable",
      continueButton: "Continuer",
      checkbox: "Je confirme que l'adresse que j'ai entrée est exacte.",
      context: {
        homeAddress: "Adresse du domicile",
        mailingAddress: "Adresse postale",
      },
    },
  },
  errorMessage: {
    mailing: {
      addressRequired: "Entrez l'adresse postale, normalement le numéro et le nom de la rue",
      charactersValid: "Seuls les lettres, les chiffres et les caractères suivants sont acceptés\u00A0: apostrophe ('), virgule (,), point (.), trait d'union (-) et parenthèse ()",
      cityRequired: "Entrez une ville ou une municipalité pour votre adresse postale",
      countryRequired: "Sélectionnez un pays pour votre adresse postale",
      invalidPostalZipCodeForCountry: "Un code postal canadien a été entré dans l'adresse postale mais le Canada n'a pas été choisi comme pays. Veuillez choisir Canada, et la bonne province, ou changer le code postal",
      invalidPostalZipCodeForProvince: "Le code postal ne correspond pas à la province ou au territoire que vous avez sélectionné",
      postalZipCodeRequired: "Entrez un code postal ou un code postal américain pour votre adresse postale",
      postalZipCodeValid: "Entrez un code postal pour l'adresse postale dans le bon format, par exemple A1A 1A1. Les lettres D, F, I, O, Q ou U ne peuvent pas être utilisées.",
      provinceStateRequired: "Sélectionnez une province, un territoire, un état ou une région pour votre adresse postale",
      zipCodeValid: "Entrez un code postal américain pour l'adresse postale dans le bon format, par exemple 12345 ou 12345-6789",
    },
    home: {
      addressRequired: "Entrez l'adresse du domicile, normalement le numéro et le nom de la rue",
      charactersValid: "Seuls les lettres, les chiffres et les caractères suivants sont acceptés\u00A0: apostrophe ('), virgule (,), point (.), trait d'union (-) et parenthèse ()",
      cityRequired: "Entrez une ville ou une municipalité pour votre adresse du domicile",
      countryRequired: "Sélectionnez un pays pour votre adresse du domicile",
      invalidPostalZipCodeForCountry: "Un code postal canadien a été saisi pour l'adresse du domicile, mais le Canada n'a pas été choisi comme pays. Veuillez choisir Canada, et la bonne province, ou changer le code postal",
      invalidPostalZipCodeForProvince: "Le code postal ne correspond pas à la province ou au territoire que vous avez sélectionné",
      postalZipCodeRequired: "Entrez un code postal ou un code postal américain pour votre adresse du domicile",
      postalZipCodeValid: "Entrez un code postal pour l'adresse du domicile dans le bon format, par exemple A1A 1A1. Les lettres D, F, I, O, Q ou U ne peuvent pas être utilisées.",
      provinceStateRequired: "Sélectionnez une province, un territoire, un état ou une région pour votre adresse du domicile",
      zipCodeValid: "Entrez un code postal américain pour l'adresse du domicile dans le bon format, par exemple 12345 ou 12345-6789",
    },
  },
  killswitch: {
    title: "Veuillez patienter",
    overloaded: "Nous recevons beaucoup de visiteurs en ce moment, ce qui ralentit le processus. Vous pourrez continuer lorsque le minuteur atteindra zéro.",
    dontWorryBeHappy: "Ne vous inquiétez pas, vos renseignements sont enregistrés. Ne fermez pas votre navigateur, sinon vous devrez recommencer l'application.",
    remainingTime: "Accéder à l'application dans\u00A0: {{mins}} min {{secs}} sec",
  },
  status: {
    complete: "Terminé",
    error: "Erreur",
    new: "Nouveau",
    optional: "Facultatif",
  },
  navigation: {
    previous: "Précédent",
    next: "Suivant",
  },
  hubNavigationValidation: {
    incompleteSection: "Vous devez compléter la section «\u00A0{{section}}\u00A0» avant de continuer.",
    incompleteChildSection: "Vous devez compléter la section «\u00A0{{section}}\u00A0» pour l'enfant {{childNumber}} avant de continuer.",
    noChildren: "Vous devez ajouter au moins un enfant avant de continuer.",
  },
  stepper: {
    status: {
      completed: "\u0020completé",
      upcoming: "\u0020non complété",
    },
  },
  sectionsCompleted_one: "{{number}} sur {{count}} section remplie.",
  sectionsCompleted_other: "{{number}} sur {{count}} sections remplies.",
} as const;

export default ns;
