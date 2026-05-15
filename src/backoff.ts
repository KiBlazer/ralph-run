export function calcBackoffSeconds(attempt: number, baseSeconds: number, capSeconds: number): number {
  const raw = Math.min(capSeconds, baseSeconds * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = raw * 0.2 * Math.random();
  return raw + jitter;
}
