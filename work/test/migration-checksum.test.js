const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { migrationChecksums, matchesChecksum } = require('../scripts/migration-checksum');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('checksum de migration e o mesmo com LF ou CRLF e aceita registros feitos nos dois formatos', () => {
  const lf = 'begin\n  null;\nend;\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.equal(migrationChecksums(lf).canonical, sha(lf));
  assert.equal(migrationChecksums(Buffer.from(crlf)).canonical, sha(lf));
  assert.ok(matchesChecksum(sha(lf), crlf));
  assert.ok(matchesChecksum(sha(crlf), lf));
  assert.ok(!matchesChecksum(sha('outro'), lf));
  assert.ok(!matchesChecksum(null, lf));
});
