import {
  acknowledgeIndividualPlayback,
  readIndividualPlayback,
  type IndividualPlaybackEvent,
  type PlaybackReceiptScope,
} from "./playback-individual-storage.candidate";

// The exchange must authenticate the caller, use the trusted API origin,
// reject redirects and bypass caches. No credential issuance here.
type ReceiptExchange = (
  events: readonly IndividualPlaybackEvent[],
) => Promise<Response>;

const MAX_RECEIPT_BYTES = 1024 * 1024;

async function readReceipt(response: Response): Promise<unknown> {
  if (
    (response.status !== 200 && response.status !== 201) ||
    response.redirected ||
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json" ||
    !response.body
  ) {
    throw new Error("POP_RECEIPT_HTTP_INVALID");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RECEIPT_BYTES) {
        throw new Error("POP_RECEIPT_HTTP_TOO_LARGE");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(text) as unknown;
}

/** Unwired candidate: an HTTP/network error never authorizes local cleanup. */
export async function flushIndividualPlayback(
  scope: PlaybackReceiptScope,
  exchange: ReceiptExchange,
  limit: number,
): Promise<{ attempted: number; removed: number }> {
  const bound = Object.freeze({ ...scope });
  const sent = Object.freeze(await readIndividualPlayback(bound, limit));
  if (sent.length === 0) return { attempted: 0, removed: 0 };
  const response = await exchange(sent);
  const receipt = await readReceipt(response);
  const removed = await acknowledgeIndividualPlayback(bound, sent, receipt);
  return { attempted: sent.length, removed };
}
