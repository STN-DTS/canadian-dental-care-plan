type RequestContext = {
  requestId: string;
  method: string;
  routeTemplate: string;
  rawUrl: string;
  headers: Record<string, string>;
};

export async function handle(ctx: RequestContext): Promise<number> {
  await Promise.resolve();
  const status = 204;
  return status;
}
