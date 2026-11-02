import { stat } from "node:fs/promises";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

const locks = new Map<string, Promise<void>>();

/** Runs `fn` once no other call with the same `key` is running in this process. */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  locks.set(key, mine);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === mine) locks.delete(key);
  }
}
