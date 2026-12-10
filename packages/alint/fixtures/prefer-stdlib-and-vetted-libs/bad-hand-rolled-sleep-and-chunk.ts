// Fixture: hand-rolled sleep wrapper and array chunk helper instead of node:timers/promises and es-toolkit.

// alint-expect
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// alint-expect
export function chunkItems<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}
