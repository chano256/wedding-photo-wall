import { tableCodeSchema, type TableInfo } from '@wedding/shared';
import { Hono } from 'hono';
import type { DB } from '../db';
import { readSettings } from '../settings';

/** What the guest upload page needs on load: which table this is, and whether uploads are open. */
export function tableRoutes({ db }: { db: DB }) {
  const app = new Hono();

  app.get('/:code', (c) => {
    c.header('Cache-Control', 'no-store');
    const code = c.req.param('code');
    const row = tableCodeSchema.safeParse(code).success
      ? (db.prepare('SELECT label FROM seating_tables WHERE code = ?').get(code) as { label: string } | undefined)
      : undefined;
    if (!row) {
      return c.json(
        { error: 'unknown_table', message: 'We did not recognise that table. Please scan the QR code on your table again.' },
        404,
      );
    }
    const info: TableInfo = { label: row.label, uploadsPaused: readSettings(db).uploadsPaused };
    return c.json(info);
  });

  return app;
}
