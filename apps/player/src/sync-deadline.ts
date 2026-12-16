/** Bound cooperative network work without releasing an active mutation early. */
export async function withSyncDeadline<T>(
  session: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 30_000,
): Promise<T> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("INVALID_SYNC_DEADLINE");
  }
  if (session.aborted) throw new Error("SYNC_SESSION_INVALIDATED");

  const controller = new AbortController();
  const cancel = () => controller.abort();
  session.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const result = await work(controller.signal);
    if (controller.signal.aborted) throw new Error("SYNC_REQUEST_ABORTED");
    return result;
  } finally {
    clearTimeout(timer);
    session.removeEventListener("abort", cancel);
  }
}
