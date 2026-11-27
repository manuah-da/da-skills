// Runs every test file: npm test
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).concat('smoke.js');
let failed = 0;
for (const f of files) {
  try { execFileSync(process.execPath, [path.join(__dirname, f)], { stdio: 'pipe' }); console.log('ok  ', f); }
  catch (e) { failed++; console.log('FAIL', f + '\n' + String(e.stderr || e.stdout).slice(0, 2000)); }
}
process.exitCode = failed ? 1 : 0;
