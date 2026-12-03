'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function submitClasses(role) {
  const source = readFileSync(
    path.join(__dirname, '..', 'apps', role, 'pages', role, 'login.tsx'),
    'utf8',
  );
  const matches = [...source.matchAll(/<button\s+type="submit"\s+disabled=\{\w+\}\s+className="([^"]+)"/g)];
  assert.equal(matches.length, 1, role + ': expected one primary login submit button');
  return matches[0][1].trim().split(/\s+/).sort();
}

test('login submit buttons preserve Driver branding across portals', () => {
  const driver = submitClasses('driver');
  for (const token of [
    'bg-yellow-400', 'hover:bg-yellow-500', 'text-black', 'font-bold',
    'rounded-xl', 'py-3.5', 'px-4', 'text-sm', 'w-full',
    'active:scale-[0.98]', 'disabled:opacity-50', 'disabled:pointer-events-none',
  ]) {
    assert.ok(driver.includes(token), 'Driver missing required class: ' + token);
  }
  for (const role of ['advertiser', 'admin']) {
    assert.deepEqual(submitClasses(role), driver, role + ': primary button differs from Driver');
  }
});

test('Driver password visibility toggle has an accessible name and stays in keyboard order', () => {
  const source = readFileSync(
    path.join(__dirname, '..', 'apps', 'driver', 'pages', 'driver', 'login.tsx'),
    'utf8',
  );
  const toggle = source.match(/<button\s+type="button"\s+onClick=\{\(\) => setShowPassword\(!showPassword\)\}([\s\S]*?)>/);
  assert.ok(toggle, 'Driver password visibility toggle must exist');
  assert.doesNotMatch(toggle[1], /tabIndex=\{-1\}/);
  assert.match(toggle[1], /aria-label=\{\s*showPassword \? "Ocultar contraseña" : "Mostrar contraseña"\s*\}/);
});
