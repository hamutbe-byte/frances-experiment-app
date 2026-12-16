type Write = () => Promise<unknown>;
const pending = new Map<string, Map<Write, Promise<boolean>>>();

// Keep trial transitions fast, but retain failed writes until the final save barrier.
export function queueAnswer(session: string, write: Write) {
  const jobs = pending.get(session) ?? new Map<Write, Promise<boolean>>();
  pending.set(session, jobs);
  jobs.set(write, write().then(() => {
    jobs.delete(write);
    if (!jobs.size) pending.delete(session);
    return true;
  }, () => false));
}

export async function flushAnswers(session: string) {
  const jobs = pending.get(session);
  if (!jobs) return;
  for (const [write, result] of jobs) {
    if (!await result) {
      await write();
      jobs.delete(write);
    }
  }
  if (!jobs.size) pending.delete(session);
}
