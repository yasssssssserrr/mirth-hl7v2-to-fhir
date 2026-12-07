'use strict';
// Maps every message in messages/ to a FHIR transaction Bundle in out/bundles/ (the CI validates these).
// Usage: node scripts/to-bundles.js [outDir]
const fs = require('node:fs');
const path = require('node:path');
const V2ToFhir = require('../src/v2-to-fhir.js');

const messages = path.join(__dirname, '..', 'messages');
const outDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'out', 'bundles'));
fs.mkdirSync(outDir, { recursive: true });

for (const file of fs.readdirSync(messages).filter((name) => name.endsWith('.hl7')).sort()) {
  const bundle = V2ToFhir.mapMessage(fs.readFileSync(path.join(messages, file), 'utf8'));
  const target = path.join(outDir, file.replace(/\.hl7$/, '.json'));
  fs.writeFileSync(target, JSON.stringify(bundle, null, 2) + '\n');
  console.log(`${file}: ${bundle.entry.length} resources -> ${path.relative(process.cwd(), target)}`);
}
