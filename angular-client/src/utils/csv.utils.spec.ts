import { csvField, csvText, fromCsvText, splitCsvLine } from './csv.utils';

describe('CSV fields', () => {
  it('splits a line into its fields, unquoting quoted ones', () => {
    expect(splitCsvLine('a,"b, c","say ""hi""",,d')).toEqual(['a', 'b, c', 'say "hi"', '', 'd']);
  });

  it('reads back the fields it writes', () => {
    const fields = ['plain', 'a, b', 'say "hi"', '-1 * a', '=SUM(A1)', ''];

    expect(splitCsvLine(fields.map(csvText).join(',')).map(fromCsvText)).toEqual(fields);
  });

  it('quotes only fields that need it', () => {
    expect([csvField('a'), csvField('a,b'), csvField('a\nb')]).toEqual(['a', '"a,b"', '"a\nb"']);
  });

  it("guards a formula-like text field with a leading '", () => {
    expect([csvText('=1+1'), csvText('-x'), csvText('x-1')]).toEqual(["'=1+1", "'-x", 'x-1']);
  });
});
