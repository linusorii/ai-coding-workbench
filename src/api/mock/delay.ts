/** Resolves after `ms` — used by mock adapters to keep skeletons visible. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
