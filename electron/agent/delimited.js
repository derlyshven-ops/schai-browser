'use strict';

function parseDelimited(text, delimiter, { maxRows = Infinity, skipBlankLines = false } = {}) {
  const rows = [];
  const source = text.replace(/^\uFEFF/, '');
  let row = [];
  let field = '';
  let quoted = false;
  let recordStart = 0;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (!skipBlankLines || i > recordStart) {
        row.push(field);
        rows.push(row);
        if (rows.length === maxRows) return rows;
      }
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      recordStart = i + 1;
      row = [];
      field = '';
    } else field += char;
  }
  if (recordStart < source.length) rows.push([...row, field]);
  return rows;
}

function detectDelimiter(text, extension) {
  if (/\.tsv$/i.test(extension)) return '\t';

  // Decimal commas and separators within quoted cells do not establish columns.
  // Choose the delimiter with the most records sharing a multi-column layout.
  let delimiter = ',';
  let bestScore = 0;
  for (const candidate of [',', ';', '\t']) {
    const widths = new Map();
    for (const row of parseDelimited(text, candidate, { maxRows: 16, skipBlankLines: true })) {
      if (row.length < 2) continue;
      const count = (widths.get(row.length) || 0) + 1;
      widths.set(row.length, count);
      if (count > bestScore) {
        bestScore = count;
        delimiter = candidate;
      }
    }
  }
  return delimiter;
}

module.exports = { parseDelimited, detectDelimiter };
