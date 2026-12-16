// CSV para Excel brasileiro: separador ";", BOM UTF-8 e quebra de linha CRLF.
function cell(value) {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // evita "injeção de fórmula" ao abrir no Excel
  if (/[;"\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}
function toCsv(rows) {
  return '\uFEFF' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
module.exports = { toCsv };
