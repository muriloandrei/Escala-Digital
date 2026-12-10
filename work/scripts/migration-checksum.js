const crypto = require('node:crypto');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// O Git guarda as migrations com LF; no Windows o checkout vira CRLF. O checksum canonico e o do
// conteudo com LF (o mesmo gravado pelo servidor Linux). Um registro feito a partir de um checkout
// CRLF tambem e aceito, sem reescrever o que ja esta no ledger.
function migrationChecksums(content) {
  const text = Buffer.isBuffer(content) ? content.toString('utf8') : String(content);
  const lf = text.replace(/\r\n/g, '\n');
  return { canonical: sha256(lf), accepted: new Set([sha256(lf), sha256(lf.replace(/\n/g, '\r\n'))]) };
}

function matchesChecksum(recorded, content) {
  return Boolean(recorded) && migrationChecksums(content).accepted.has(String(recorded));
}

module.exports = { migrationChecksums, matchesChecksum };
