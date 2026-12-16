export interface AuditService {
  recordLookup(action: string): void;
}

export interface ClientRepo {
  findStatus(clientNumber: string): Promise<{ eligible: boolean }>;
}

export async function getClientStatus(cache: { getOrSet: <T>(opts: { key: string; ttl: number; grace?: number; factory: () => Promise<T> }) => Promise<T> }, repo: ClientRepo, audit: AuditService, clientNumber: string) {
  return await cache.getOrSet({
    key: clientNumber,
    ttl: 60_000,
    grace: 300_000,
    factory: async () => {
      audit.recordLookup('client.status');
      return await repo.findStatus(clientNumber);
    },
  });
}
