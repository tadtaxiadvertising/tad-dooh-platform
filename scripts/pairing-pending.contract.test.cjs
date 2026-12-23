const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = (path) => readFileSync(join(__dirname, "..", path), "utf8");

test("React pairing exposes pending status, not simulated credentials", () => {
  const source = read("apps/driver/components/onboarding/HardwarePairingStep.tsx");
  assert.match(source, /Hardware pendiente de vinculación/);
  assert.match(source, /Continuar sin vincular/);
  assert.doesNotMatch(source, /Math\.random|QRCodeSVG|Simular Éxito|04:59/);
});

test("Flutter onboarding does not claim hardware activation", () => {
  const source = read("apps/driver-flutter/lib/screens/onboarding_screen.dart");
  assert.match(source, /Hardware pendiente de vinculación/);
  assert.match(source, /CONTINUAR SIN VINCULAR/);
  assert.match(source, /Inscripción pendiente de activación/);
  assert.doesNotMatch(source, /PairingState\.paired|_submitPin|mobile_scanner/);
});
