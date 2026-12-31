// Postgres inside Node (PGlite), loaded with the same SQL that Supabase runs.
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

export async function openDb(dir?: string) {
  const db = new PGlite(dir);
  const exists = await db.query<{ t: string | null }>("select to_regclass('public.exam_cycles')::text as t");
  if (!exists.rows[0].t) {
    for (const f of ['../supabase/migrations/001_init.sql', '../supabase/seed.sql']) {
      await db.exec(await readFile(new URL(f, import.meta.url), 'utf8'));
    }
    await db.exec("insert into admin_users values ('dev-admin', 'admin')");
  }
  // Later migrations are written to be repeatable, so existing local data picks them up.
  const folder = new URL('../supabase/migrations/', import.meta.url);
  for (const f of (await readdir(folder)).sort().slice(1)) await db.exec(await readFile(new URL(f, folder), 'utf8'));
  async function rpc(fn: string, args: Record<string, unknown> = {}) {
    const names = Object.keys(args);
    const list = names.map((n, i) => `${n} => $${i + 1}`).join(', ');
    const res = await db.query<{ r: any }>(`select ${fn}(${list}) as r`, names.map((n) => args[n]));
    return res.rows[0].r;
  }
  return { db, rpc };
}
