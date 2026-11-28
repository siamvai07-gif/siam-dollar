const FORMULA_PREFIX = /^[\u0000-\u0020\u00a0\uFEFF]*[=+\-@]/;
const CONTROL_PREFIX = /^[\t\r\n]/;

export function escapeCsvCell(value: unknown) {
  const text = String(value ?? '');
  const safeText = FORMULA_PREFIX.test(text) || CONTROL_PREFIX.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}
