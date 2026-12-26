type Checkpoint = { id: string; url: string; body: string };
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const drains = new Map<string, Promise<void>>();

function readQueue(storage: DraftStorage, key: string): Checkpoint[] {
  const queue = JSON.parse(storage.getItem(key) ?? "[]");
  if (!Array.isArray(queue)) throw new Error("Invalid NVLT checkpoint queue");
  return queue;
}

// Persist before advancing the screen. The server still receives checkpoints in
// order, including after the participant closes or reloads the browser.
export function enqueueNvltCheckpoint(storage: DraftStorage, key: string, url: string, body: string) {
  storage.setItem(key, JSON.stringify([...readQueue(storage, key), { id: crypto.randomUUID(), url, body }]));
}

export function flushNvltCheckpoints(storage: DraftStorage, key: string, send: typeof fetch = fetch): Promise<void> {
  const active = drains.get(key);
  if (active) return active;
  const drain = async () => {
    for (;;) {
      const next = readQueue(storage, key)[0];
      if (!next) return;
      const response = await send(next.url, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: next.body });
      if (!response.ok) throw new Error("NVLT checkpoint could not be saved");
      const remaining = readQueue(storage, key).filter(item => item.id !== next.id);
      if (remaining.length) storage.setItem(key, JSON.stringify(remaining));
      else storage.removeItem(key);
    }
  };
  const job = drain().finally(() => drains.delete(key));
  drains.set(key, job);
  return job;
}
