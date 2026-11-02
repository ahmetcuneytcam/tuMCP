import { stat } from "node:fs/promises";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const exists = (path) => stat(path).then(() => true, () => false);
const locks = new Map();
/** Runs `fn` once no other call with the same `key` is running in this process. */
export async function withLock(key, fn) {
    const previous = locks.get(key) ?? Promise.resolve();
    let release;
    const mine = new Promise((resolve) => (release = resolve));
    locks.set(key, mine);
    await previous;
    try {
        return await fn();
    }
    finally {
        release();
        if (locks.get(key) === mine)
            locks.delete(key);
    }
}
