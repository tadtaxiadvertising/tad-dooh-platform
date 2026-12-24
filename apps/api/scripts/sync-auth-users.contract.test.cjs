const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const ts = require("typescript");

const source = readFileSync(path.join(__dirname, "sync-auth-users.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.length, 0);

for (const configured of [false, true]) {
  test("retired auth sync refuses before any dependency or credential access (configured=" + configured + ")", () => {
    const operations = [];
    const errors = [];
    const fakeProcess = {
      exitCode: 0,
      env: new Proxy({}, {
        get(_target, key) {
          operations.push("environment:" + String(key));
          return configured ? "synthetic-value-never-used" : undefined;
        },
      }),
      exit(code) { this.exitCode = code; throw new Error("unexpected immediate process exit"); },
    };
    const context = {
      require(name) {
        operations.push("require:" + name);
        throw new Error("retired script attempted to load a dependency");
      },
      process: fakeProcess,
      exports: {},
      console: {
        error(...args) { errors.push(args.join(" ")); },
        log() { operations.push("unexpected success log"); },
      },
    };
    // No real process, env, filesystem, database or network access in this VM.
    vm.runInNewContext(compiled.outputText, context, { timeout: 1000 });
    assert.deepEqual(operations, []);
    assert.equal(fakeProcess.exitCode, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /retired.*individual.*reconciliation/i);
    assert.doesNotMatch(errors[0], /synthetic-value-never-used/);
  });
}
