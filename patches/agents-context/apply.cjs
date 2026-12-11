const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const pkg = path.resolve(__dirname, '../../node_modules/@librechat/agents');
const { version } = require(path.join(pkg, 'package.json'));
if (version !== '4.2.7')
  throw new Error('Review the context patch for @librechat/agents ' + version);

const manifest = require('./4.2.7.json');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const pending = [];
for (const [file, { before, after, edits }] of Object.entries(manifest)) {
  const target = path.join(pkg, file);
  let data = fs.readFileSync(target, 'utf8');
  if (hash(data) === after) continue;
  if (hash(data) !== before) throw new Error('Unexpected upstream contents in ' + file);
  for (const [original, replacement] of edits) {
    data = data.replace(original, () => replacement);
  }
  if (hash(data) !== after) throw new Error('Context patch verification failed for ' + file);
  pending.push([target, data]);
}
for (const [target, data] of pending) {
  const temporary = target + '.fork-' + process.pid;
  fs.writeFileSync(temporary, data);
  fs.renameSync(temporary, target);
}
