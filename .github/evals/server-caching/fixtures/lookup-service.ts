export interface LookupRepository {
  listPlans(locale: 'en' | 'fr'): Promise<{ id: string; label: string }[]>;
}

export class DentalPlanLookupService {
  constructor(private readonly repository: LookupRepository) {}

  async listPlans(locale: 'en' | 'fr') {
    return await this.repository.listPlans(locale);
  }
}
