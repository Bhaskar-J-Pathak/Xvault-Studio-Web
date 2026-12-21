import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

export interface CharacterCheckpoints {
  values: Record<string, unknown>;
  save(key: string, value: unknown, step: string): Promise<void>;
}
const storage = new AsyncLocalStorage<CharacterCheckpoints>();

export function withCharacterCheckpoints<T>(checkpoints: CharacterCheckpoints, work: () => Promise<T>) {
  return storage.run(checkpoints, work);
}

/** Private model outputs are saved in the database, never browser or analytics. */
export async function checkpointCharacterModel<T>(input: unknown, step: string, work: () => Promise<T>): Promise<T> {
  const checkpoints = storage.getStore();
  if (!checkpoints) return work();
  const key = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  if (Object.hasOwn(checkpoints.values, key)) return checkpoints.values[key] as T;
  const value = await work();
  // Publish the local cache only after the fenced database write succeeds.
  await checkpoints.save(key, value, step);
  checkpoints.values[key] = value;
  return value;
}
