import { tableCodeSchema, type TableInfo } from '@wedding/shared';
import { Hono } from 'hono';
import type { DB } from '../db';
import { commitDevice, resolveDevice } from '../device';
import { readSettings } from '../settings';

/** What the guest upload page needs on load: which table this is, and whether uploads are open. */
export function tableRoutes({ db, newDeviceId }: { db: DB; newDeviceId?: () => string }) {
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
    // Give the guest their anonymous device cookie as soon as the page loads. The upload page
    // only enables its button after this response, so the cookie is in place before any upload
    // starts. Without this, two uploads started at the same moment would each get a different
    // device id and only one would be able to finish.
    commitDevice(c, resolveDevice(c, newDeviceId));
    const settings = readSettings(db);
    const info: TableInfo = {
      label: row.label,
      uploadsPaused: settings.uploadsPaused,
      themeAccent: settings.themeAccent,
    };
    return c.json(info);
  });

  return app;
}
