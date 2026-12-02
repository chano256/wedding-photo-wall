import { tableCodeSchema } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import {
  buildTableUrl,
  CODE_ALPHABET,
  CODE_LENGTH,
  createTables,
  generateTableCode,
  listTables,
  MAX_TABLES,
  seedTables,
  toCsv,
  wantedLabels,
} from '../src/tables';
import { freshDb } from './helpers';

describe('generateTableCode', () => {
  it('produces readable, URL-safe codes that the API schema accepts', () => {
    for (let i = 0; i < 500; i++) {
      const code = generateTableCode();
      expect(code).toHaveLength(CODE_LENGTH);
      expect([...code].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
      expect(tableCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it('avoids lookalike characters', () => {
    expect(CODE_ALPHABET).not.toMatch(/[01ilo]/);
  });

  it('does not repeat in a realistic batch', () => {
    const codes = new Set(Array.from({ length: 2000 }, () => generateTableCode()));
    expect(codes.size).toBe(2000);
  });
});

describe('seedTables', () => {
  it('creates numbered tables with unique codes', () => {
    const db = freshDb();
    const result = seedTables(db, { count: 5 });
    expect(result.created.map((t) => t.label)).toEqual(['Table 1', 'Table 2', 'Table 3', 'Table 4', 'Table 5']);
    expect(result.existing).toEqual([]);
    expect(new Set(result.created.map((t) => t.code)).size).toBe(5);
    expect(listTables(db)).toHaveLength(5);
  });

  it('is idempotent and never changes existing codes', () => {
    const db = freshDb();
    const first = seedTables(db, { count: 3 });
    const again = seedTables(db, { count: 3 });
    expect(again.created).toEqual([]);
    expect(again.existing).toEqual(first.created);
    expect(listTables(db)).toEqual(first.created);
  });

  it('only adds the missing tables when the count grows', () => {
    const db = freshDb();
    const first = seedTables(db, { count: 3 });
    const grown = seedTables(db, { count: 5 });
    expect(grown.created.map((t) => t.label)).toEqual(['Table 4', 'Table 5']);
    expect(grown.existing).toEqual(first.created);
  });

  it('supports named extra tables, once only', () => {
    const db = freshDb();
    const a = seedTables(db, { count: 2, extras: ['Head table', ' Kids table '] });
    expect(a.created.map((t) => t.label)).toEqual(['Table 1', 'Table 2', 'Head table', 'Kids table']);
    const b = seedTables(db, { count: 2, extras: ['Head table'] });
    expect(b.created).toEqual([]);
  });

  it('allows extras without numbered tables', () => {
    const db = freshDb();
    expect(seedTables(db, { count: 0, extras: ['Head table'] }).created).toHaveLength(1);
  });

  it('retries when a generated code collides', () => {
    const db = freshDb();
    seedTables(db, { count: 1 }, () => 'aaaaaaaa');
    const codes = ['aaaaaaaa', 'aaaaaaaa', 'bbbbbbbb'];
    const result = seedTables(db, { count: 2 }, () => codes.shift() ?? 'zzzzzzzz');
    expect(result.created.map((t) => t.code)).toEqual(['bbbbbbbb']);
  });

  it('gives up with a clear error if codes keep colliding', () => {
    const db = freshDb();
    seedTables(db, { count: 1 }, () => 'aaaaaaaa');
    expect(() => seedTables(db, { count: 2 }, () => 'aaaaaaaa')).toThrow(/unique code/);
  });

  it('is all-or-nothing: a failure part-way leaves nothing behind', () => {
    const db = freshDb();
    let calls = 0;
    const flaky = () => {
      if (++calls === 3) throw new Error('boom');
      return generateTableCode();
    };
    expect(() => seedTables(db, { count: 5 }, flaky)).toThrow('boom');
    expect(listTables(db)).toEqual([]);
  });
});

describe('createTables', () => {
  it('creates Table 1..N on an empty database and appends after existing tables', () => {
    const db = freshDb();
    const first = createTables(db, 3);
    expect(first.map((t) => t.label)).toEqual(['Table 1', 'Table 2', 'Table 3']);

    // Rename Table 1 to a custom label, then add 2 more tables: should continue at Table 4, Table 5.
    db.prepare('UPDATE seating_tables SET label = ? WHERE id = ?').run('Head Table', first[0]!.id);
    const second = createTables(db, 2);
    expect(second.map((t) => t.label)).toEqual(['Table 4', 'Table 5']);
    expect(listTables(db).map((t) => t.label)).toEqual(['Head Table', 'Table 2', 'Table 3', 'Table 4', 'Table 5']);
  });

  it('enforces count bounds and the total MAX_TABLES ceiling', () => {
    const db = freshDb();
    expect(() => createTables(db, 0)).toThrow(/count/);
    expect(() => createTables(db, -1)).toThrow(/count/);
    createTables(db, MAX_TABLES);
    expect(() => createTables(db, 1)).toThrow(/at most/);
  });
});

describe('wantedLabels validation', () => {
  it('rejects bad counts', () => {
    for (const count of [-1, 1.5, Number.NaN, MAX_TABLES + 1]) {
      expect(() => wantedLabels({ count })).toThrow(/count/);
    }
  });
  it('rejects empty and oversized extras, and doing nothing', () => {
    expect(() => wantedLabels({ count: 1, extras: ['  '] })).toThrow(/empty/);
    expect(() => wantedLabels({ count: 1, extras: ['x'.repeat(61)] })).toThrow(/limited/);
    expect(() => wantedLabels({ count: 0 })).toThrow(/nothing to create/);
  });
  it('allows the maximum', () => {
    expect(wantedLabels({ count: MAX_TABLES })).toHaveLength(MAX_TABLES);
  });
});

describe('label uniqueness is enforced by the database', () => {
  it('rejects a duplicate label', () => {
    const db = freshDb();
    db.prepare("INSERT INTO seating_tables (code, label) VALUES ('code0001', 'Table 1')").run();
    expect(() => db.prepare("INSERT INTO seating_tables (code, label) VALUES ('code0002', 'Table 1')").run()).toThrow(
      /UNIQUE/,
    );
  });
});

describe('links and CSV', () => {
  it('builds URLs without doubled slashes', () => {
    expect(buildTableUrl('http://192.168.1.23:5173', 'abc12345')).toBe('http://192.168.1.23:5173/t/abc12345');
    expect(buildTableUrl('https://wall.example.com//', 'abc12345')).toBe('https://wall.example.com/t/abc12345');
  });

  it('writes CSV and quotes awkward labels', () => {
    const csv = toCsv([
      { label: 'Table 1', code: 'abc12345', url: 'http://x/t/abc12345' },
      { label: 'Bride, "Groom" & family', code: 'def67890', url: 'http://x/t/def67890' },
    ]);
    expect(csv).toBe(
      'label,code,url\nTable 1,abc12345,http://x/t/abc12345\n"Bride, ""Groom"" & family",def67890,http://x/t/def67890\n',
    );
  });
});
