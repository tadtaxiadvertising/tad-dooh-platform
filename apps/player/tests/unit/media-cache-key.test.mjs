import test from "node:test";
import assert from "node:assert/strict";
import { legacyMediaCacheKey, mediaCacheKey, mediaChecksum } from "../../src/media-cache-key.ts";

const url = "https://fixture.invalid/ad.mp4";
test("different checksums at one URL get separate keys", () => {
  assert.notEqual(mediaCacheKey({ url, checksum: "A" }), mediaCacheKey({ url, checksum: "B" }));
  assert.equal(mediaCacheKey({ url, checksum: "A", version: 1 }), mediaCacheKey({ url, checksum: "A", version: 2 }));
});
test("JSON tuple does not conflate delimiters", () => {
  assert.notEqual(mediaCacheKey({ url: "a:b", checksum: "c" }), mediaCacheKey({ url: "a", checksum: "b:c" }));
});
test("placeholder revisions separate and cannot fall back to guessed legacy rows", () => {
  for (const checksum of ["no-checksum", "manual-upload", null]) {
    assert.notEqual(mediaCacheKey({ url, checksum, version: 1 }), mediaCacheKey({ url, checksum, version: 2 }));
    assert.equal(legacyMediaCacheKey({ url, checksum, version: 1 }), null);
  }
});
test("legacy compatibility and hashMd5 normalization", () => {
  assert.equal(mediaChecksum({ url, checksum: "no-checksum", hashMd5: "digest" }), "digest");
  assert.equal(legacyMediaCacheKey({ url, checksum: "digest", version: 1 }), url);
  assert.equal(legacyMediaCacheKey({ url, checksum: "no-checksum" }), url);
});
