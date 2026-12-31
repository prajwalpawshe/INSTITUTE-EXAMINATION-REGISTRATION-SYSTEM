// Local API: embedded database, simulated payments, emails written to .dev/outbox.
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { openDb } from './db.ts';
import { createHandler } from '../supabase/functions/api/handler.ts';

const PORT = Number(process.env.API_PORT ?? 8787);
const data = process.env.DEV_DATA ?? '.dev';
const password = process.env.ADMIN_DEV_PASSWORD ?? 'admin123';
await mkdir(`${data}/outbox`, { recursive: true });
const { rpc } = await openDb(`${data}/db`);

const handle = createHandler({
  rpc,
  gateway: {
    mock: true, keyId: 'mock', keySecret: 'mock-secret', webhookSecret: 'mock-webhook-secret',
    createOrder: async () => `mock_order_${crypto.randomUUID()}`,
    fetchPayment: async () => { throw new Error('No real gateway in development'); },
    capture: async (p) => p,
  },
  async mail(m) {
    const id = `${Date.now()}-${m.to.replace(/[^a-z0-9]/gi, '_')}`;
    await writeFile(`${data}/outbox/${id}.txt`, `To: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n`);
    if (m.attachment) await writeFile(`${data}/outbox/${id}.pdf`, m.attachment.bytes);
    console.log(`email -> ${m.to}: ${m.subject} (${data}/outbox/${id}.txt)`);
    return id;
  },
  emailConfigured: true,
  siteUrl: 'http://localhost:5173',
  authUser: async (token) => (token === password ? 'dev-admin' : null),
});

// Bound to localhost only: this server has simulated payments.
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 400_000) return void res.writeHead(413).end();
    chunks.push(chunk);
  }
  const response = await handle(new Request(`http://localhost:${PORT}${req.url}`, {
    method: req.method,
    headers: req.headers as Record<string, string>,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(PORT, '127.0.0.1', () => console.log(`API on http://127.0.0.1:${PORT}/api  (admin password: ${password})`));
