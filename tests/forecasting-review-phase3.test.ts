import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldPresence } from '../scripts/forecasting-review/check-bdl-fields';

test('P0 field presence counts keys and non-null values per season, once per unique row', () => {
  const row = (id: number, season: number, extra: Record<string, unknown>) => ({ id, game: { season }, ...extra });
  const pages = [
    { data: [row(1, 2026, { fga: 10, fta: null, oreb: 2 }), row(2, 2026, { fga: 7 })] },
    { data: [row(1, 2026, { fga: 10, fta: null, oreb: 2 }), row(3, 2025, { turnover: 1 })] },
    { notData: true }, null,
  ];
  const r = fieldPresence(pages, ['fga', 'fta', 'oreb', 'turnover']);
  assert.equal(r.pages, 2); assert.equal(r.unparsedPages, 2); assert.equal(r.rows, 4);
  assert.deepEqual(r.bySeason['2026'], { rows: 3, uniqueRows: 2, present: { fga: 3, fta: 2, oreb: 2, turnover: 0 }, nonNull: { fga: 3, fta: 0, oreb: 2, turnover: 0 } });
  assert.equal(r.bySeason['2025'].uniqueRows, 1); assert.equal(r.bySeason['2025'].nonNull.turnover, 1);
});
