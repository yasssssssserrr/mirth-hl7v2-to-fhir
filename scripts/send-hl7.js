'use strict';
// Minimal MLLP sender: sends each file as one HL7 v2 message and prints the ACK code it gets back.
// Usage: node scripts/send-hl7.js [--expect AA|AE] <host> <port> <file>...   (a directory sends its *.hl7 files)
// Exit code 1 when an ACK differs from the expected code (default AA) or none arrives.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const VT = 0x0b, FS = 0x1c, CR = 0x0d;
const args = process.argv.slice(2);
let expected = 'AA';
if (args[0] === '--expect') {
  expected = args[1];
  args.splice(0, 2);
}
const [host, port, ...inputs] = args;
if (!host || !port || inputs.length === 0) {
  console.error('Usage: node scripts/send-hl7.js [--expect AA|AE] <host> <port> <file-or-dir>...');
  process.exit(2);
}

const files = inputs.flatMap((input) => fs.statSync(input).isDirectory()
  ? fs.readdirSync(input).filter((name) => name.endsWith('.hl7')).sort().map((name) => path.join(input, name))
  : [input]);

function send(file) {
  // segments are separated by CR on the wire, whatever line endings the file has
  const text = fs.readFileSync(file, 'utf8').split(/\r\n|\r|\n/).filter((line) => line.trim() !== '').join('\r') + '\r';
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), host);
    const chunks = [];
    socket.setTimeout(90000, () => socket.destroy(new Error('timeout waiting for the ACK')));
    socket.on('connect', () => socket.write(Buffer.concat([Buffer.from([VT]), Buffer.from(text, 'utf8'), Buffer.from([FS, CR])])));
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const all = Buffer.concat(chunks);
      if (all.includes(FS)) {
        socket.end();
        resolve(all.toString('utf8').replace(/[\x0b\x1c]/g, '').split('\r'));
      }
    });
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('connection closed before an ACK arrived')));
  });
}

(async () => {
  let failed = false;
  for (const file of files) {
    try {
      const ack = await send(file);
      const msa = ack.find((line) => line.startsWith('MSA')) || '';
      const code = msa.split('|')[1] || '?';
      const detail = msa.split('|')[3] ? ` (${msa.split('|')[3]})` : '';
      console.log(`${path.basename(file)}: ${code}${detail}`);
      failed = failed || code !== expected;
    } catch (error) {
      console.log(`${path.basename(file)}: ${error.message}`);
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
})();
