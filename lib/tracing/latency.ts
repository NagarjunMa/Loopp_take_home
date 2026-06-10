export async function measureLatency<T>(fn: () => Promise<T>) {
  const start = performance.now();
  try {
    const value = await fn();
    return { value, latencyMs: Math.round(performance.now() - start) };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)), latencyMs: Math.round(performance.now() - start) };
  }
}
