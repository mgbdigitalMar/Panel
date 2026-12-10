// CSV files for Excel in Spanish: semicolons, UTF-8 BOM, every value quoted.

const NUMBER = /^[-+]?\d+(?:[.,:]\d+)*$/;

/**
 * One value, quoted. Text that Excel would run as a formula (a reason typed as «=HYPERLINK(…)»)
 * gets a leading apostrophe, so whoever opens the file reads it instead of executing it.
 * Numbers, hours («-1:30») and a lone dash are left as they are.
 */
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text) && text.length > 1 && !NUMBER.test(text.trim())) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function csvText(headers, rows) {
  return [headers, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n');
}

/** Downloads `rows` (arrays in the order of `headers`) as `filename`. */
export function downloadCsv(filename, headers, rows) {
  const url = URL.createObjectURL(new Blob([`\uFEFF${csvText(headers, rows)}`], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
