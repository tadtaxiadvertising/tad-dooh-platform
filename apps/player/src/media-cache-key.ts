type MediaIdentity = {
  url: string;
  checksum?: string | null;
  hashMd5?: string | null;
  version?: number | null;
};

/** Labels identify revisions, not cryptographic proof of downloaded bytes. */
export function mediaChecksum(asset: MediaIdentity): string {
  return (
    [asset.checksum, asset.hashMd5].find(
      (value): value is string =>
        typeof value === "string" &&
        value.length > 0 &&
        value !== "no-checksum" &&
        value !== "manual-upload",
    ) ?? "no-checksum"
  );
}

function revision(asset: MediaIdentity): number | null {
  return mediaChecksum(asset) === "no-checksum" &&
    typeof asset.version === "number" &&
    Number.isSafeInteger(asset.version) &&
    asset.version >= 0
    ? asset.version
    : null;
}

/** JSON tuple prevents delimiter collisions. Keep existing IDB keyPath/version. */
export function mediaCacheKey(asset: MediaIdentity): string {
  return (
    "tad-media-v2:" +
    JSON.stringify([asset.url, mediaChecksum(asset), revision(asset)])
  );
}

/** Legacy rows have no revision metadata. Never guess a missing revision. */
export function legacyMediaCacheKey(asset: MediaIdentity): string | null {
  return revision(asset) === null ? asset.url : null;
}
