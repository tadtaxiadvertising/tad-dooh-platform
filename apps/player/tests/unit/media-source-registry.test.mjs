import test from "node:test";
import assert from "node:assert/strict";
import { MediaSourceRegistry } from "../../src/media-source-registry.ts";

test("acquiring the same blob twice does not invalidate the active source", async () => {
  const registry = new MediaSourceRegistry();
  const blob = new Blob(["synthetic media"]);
  const active = registry.acquire(blob);
  const next = registry.acquire(blob);
  try {
    assert.notEqual(active, next);
    registry.release(next);
    assert.equal(await (await fetch(active)).text(), "synthetic media");
    await assert.rejects(fetch(next));
  } finally {
    registry.release(active);
    registry.release(next);
  }
});

test("release is idempotent and does not revoke another owner's source", async () => {
  const first = new MediaSourceRegistry();
  const second = new MediaSourceRegistry();
  const source = first.acquire(new Blob(["owned"]));
  const foreign = second.acquire(new Blob(["foreign"]));
  try {
    first.release(foreign);
    first.release("https://fixture.invalid/video");
    first.release(source);
    first.release(source);
    await assert.rejects(fetch(source));
    assert.equal(await (await fetch(foreign)).text(), "foreign");
  } finally {
    first.release(source);
    second.release(foreign);
  }
});
