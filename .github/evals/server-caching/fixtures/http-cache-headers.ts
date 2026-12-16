export function buildStaticAssetHeaders(): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'application/javascript');
  return headers;
}
