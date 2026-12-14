/** A CSV field, quoted when it holds a comma, a quote or a line break. */
export const csvField = (value: string): string => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/**
 * A text CSV field, with a leading ' when it starts like a spreadsheet formula (OWASP's CSV injection advice).
 * Values are numbers, written as they are, so negative ones stay numbers.
 */
export const csvText = (value: string): string => csvField(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

/** A text field as csvText wrote it, without the ' that guards a formula-like value. */
export const fromCsvText = (field: string): string => (/^'[=+\-@\t\r]/.test(field) ? field.slice(1) : field);

/** One CSV line's fields, unquoted ("" inside quotes reads as "). */
export function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}
