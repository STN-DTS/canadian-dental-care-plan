export async function checkApiHealth(ping: () => Promise<void>): Promise<void> {
  await ping();
}
