import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmDeviceDeletion } from "./device-deletion-confirmation.ts";

test("accepts explicit boolean success and preserves response", async () => {
  const data = { success: true, id: "fixture" };
  assert.equal(await confirmDeviceDeletion(Promise.resolve({ data })), data);
});

for (const data of [
  { success: false },
  { success: "true" },
  {},
  null,
  undefined,
  "",
]) {
  test("rejects unconfirmed response: " + JSON.stringify(data), async () => {
    await assert.rejects(
      confirmDeviceDeletion(Promise.resolve({ data })),
      /No se confirmó la eliminación/,
    );
  });
}

for (const status of [401, 403, 409, undefined]) {
  test("preserves original request failure: " + String(status), async () => {
    const error = Object.assign(new Error("fixture request failure"), {
      response: status === undefined ? undefined : { status },
    });
    await assert.rejects(
      confirmDeviceDeletion(Promise.reject(error)),
      (actual) => actual === error,
    );
  });
}
