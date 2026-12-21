// Exercise the real provider response handling with mocked auth and fetch only.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ts = require(root + '/node_modules/typescript');
const file = path.join(root, 'src/lib/ai.ts'), m = new Module(file, module);
m.filename = file; m.paths = Module._nodeModulePaths(root);
m.require = name => {
  assert.equal(name, 'google-auth-library');
  return { GoogleAuth: class { async getClient() { return { getAccessToken: async () => ({ token: 'synthetic-token' }) }; } } };
};
const originalCredentials = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = '{}';
m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
const originalFetch = global.fetch;
let finishReason = 'MAX_TOKENS';
global.fetch = async () => Response.json({ candidates: [{ finishReason, content: { parts: [{ text: '{"incomplete":' }] } }] });
(async () => {
  try {
    await assert.rejects(m.exports.geminiGenerate('synthetic', undefined, 100, true), /output limit/);
    assert.equal(await m.exports.geminiGenerate('synthetic', undefined, 100, false), '{"incomplete":');
    await assert.rejects(m.exports.geminiGenerate('synthetic', undefined, 100, false, 'gemini-2.5-flash', 0), /output limit/);
    finishReason = 'STOP';
    assert.equal(await m.exports.geminiGenerate('synthetic', undefined, 100, true), '{"incomplete":');
    console.log('4 provider JSON/truncation contract checks passed.');
  } finally {
    global.fetch = originalFetch;
    if (originalCredentials === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = originalCredentials;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
