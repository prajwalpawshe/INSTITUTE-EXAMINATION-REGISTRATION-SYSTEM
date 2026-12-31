import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { createHandler } from '../supabase/functions/api/handler.ts';
import { hmacHex, noGateway } from '../supabase/functions/api/services.ts';
import type { Gateway, Mail, Payment } from '../supabase/functions/api/services.ts';

let db: Awaited<ReturnType<typeof openDb>>;
let handle: (r: Request) => Promise<Response>;
const mails: Mail[] = [];
const payments = new Map<string, Payment>();
let orders = 0;
const gateway: Gateway = {
  mock: false, keyId: 'k', keySecret: 'secret', webhookSecret: 'hook',
  createOrder: async () => `order_${++orders}`,
  fetchPayment: async (id) => payments.get(id)!,
  capture: async (p) => ({ ...p, status: 'captured' }),
};

before(async () => {
  db = await openDb();
  handle = createHandler({
    rpc: db.rpc, gateway, siteUrl: 'http://site', emailConfigured: true,
    mail: async (m) => { mails.push(m); return 'id'; },
    authUser: async (t) => (t === 'good' ? 'dev-admin' : null),
  });
});

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await handle(new Request('http://x/api' + path, {
    method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }));
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, data: type.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer()) as any };
}
const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const admin = { authorization: 'Bearer good' };

async function passTest(email: string) {
  const start = (await call('POST', '/test/start', { email })).data;
  const answers: Record<string, number> = {};
  for (const q of start.questions) {
    assert.equal(q.correct_index, undefined, 'answers must not leak');
    const r = await db.db.query<{ correct_index: number }>('select correct_index from questions where id = $1', [q.id]);
    answers[q.id] = r.rows[0].correct_index;
  }
  return (await call('POST', '/test/submit', { attempt_id: start.attempt_id, answers })).data;
}

const form = (email: string) => ({
  full_name: 'Asha Rao', dob: '2008-04-02', email, phone: '9876543210', address: 'Pune',
  qualification: 'Class 12', school: 'City College', passing_year: 2026, marks: 81, declaration: true,
});

async function apply(email: string) {
  const { token } = await passTest(email);
  const r = await call('POST', '/applications', { data: form(email), token, photo: jpeg, signature: jpeg });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { id: r.data.id as string, headers: { 'x-access-token': r.data.access_token as string } };
}

async function orderFor(app: Awaited<ReturnType<typeof apply>>, slot: string) {
  const h = await call('POST', `/applications/${app.id}/hold`, { slot_id: slot }, app.headers);
  assert.equal(h.status, 200, JSON.stringify(h.data));
  return (await call('POST', `/applications/${app.id}/order`, {}, app.headers)).data.order_id as string;
}

async function pay(order: string, paymentId: string, amount = 50000) {
  payments.set(paymentId, { id: paymentId, order_id: order, amount, currency: 'INR', status: 'captured' });
  return call('POST', '/payments/verify', { order_id: order, payment_id: paymentId, signature: await hmacHex('secret', `${order}|${paymentId}`) });
}

async function webhook(order: string, paymentId: string, eventId: string, secret = 'hook') {
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: order, amount: 50000, currency: 'INR' } } } });
  return call('POST', '/webhooks/razorpay', raw, { 'x-razorpay-signature': await hmacHex(secret, raw), 'x-razorpay-event-id': eventId });
}

const slots = async () => (await call('GET', '/exam')).data.slots;

test('CORS allows the origin even when the site is under a path', async () => {
  const h = createHandler({ rpc: db.rpc, gateway, siteUrl: 'https://user.github.io/repo', mail: async () => '', emailConfigured: true, authUser: async () => null });
  const res = await h(new Request('http://x/api/exam', { method: 'OPTIONS' }));
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://user.github.io');
});

test('CORS also allows listed extra addresses, and no others', async () => {
  const h = createHandler({ rpc: db.rpc, gateway, siteUrl: 'https://main.example', extraOrigins: ['https://other.example/'], mail: async () => '', emailConfigured: true, authUser: async () => null });
  const allow = async (origin: string) =>
    (await h(new Request('http://x/api/exam', { headers: { origin } }))).headers.get('access-control-allow-origin');
  assert.equal(await allow('https://other.example'), 'https://other.example');
  assert.equal(await allow('https://evil.example'), 'https://main.example');
});

test('registration cannot skip the screening test', async () => {
  const r = await call('POST', '/applications', { data: form('skip@x.com'), photo: jpeg, signature: jpeg });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /screening test/);
});

test('screening: failing gives no token and attempts are limited', async () => {
  for (let i = 0; i < 2; i++) {
    const s = (await call('POST', '/test/start', { email: 'fail@x.com' })).data;
    const r = (await call('POST', '/test/submit', { attempt_id: s.attempt_id, answers: {} })).data;
    assert.equal(r.passed, false);
    assert.equal(r.token, null);
  }
  assert.match((await call('POST', '/test/start', { email: 'FAIL@x.com' })).data.error, /No screening attempts/);
});

test('photo and signature are required, checked and kept private', async () => {
  const { token } = await passTest('img@x.com');
  const send = (photo?: string, signature?: string) => call('POST', '/applications', { data: form('img@x.com'), token, photo, signature });
  assert.match((await send(undefined, jpeg)).data.error, /photograph/);
  assert.match((await send(jpeg)).data.error, /signature/);
  assert.match((await send('data:image/jpeg;base64,aGVsbG8=', jpeg)).data.error, /not a valid JPEG/);
  assert.match((await send(jpeg, 'data:image/jpeg;base64,/9j/' + 'A'.repeat(90_000))).data.error, /too large/);
  const ok = (await send(jpeg, jpeg)).data;
  const stored = await db.rpc('get_application_files', { p_id: ok.id });
  assert.ok(stored.photo.startsWith('/9j/') && stored.signature.startsWith('/9j/'));
  const view = (await call('GET', `/applications/${ok.id}`, undefined, { 'x-access-token': ok.access_token })).data;
  assert.equal(view.photo, undefined);
});

test('find my application: link goes to the inbox only, with a limit', async () => {
  const app = await apply('lost@x.com');
  const before = mails.length;
  const r = await call('POST', '/find', { email: 'LOST@x.com' });
  assert.deepEqual(r.data, { sent: true });
  assert.ok(mails.at(-1)!.text.includes(app.id));
  assert.deepEqual((await call('POST', '/find', { email: 'nobody@x.com' })).data, { sent: true });
  assert.equal(mails.length, before + 1);
  for (let i = 0; i < 4; i++) await call('POST', '/find', { email: 'lost@x.com' });
  assert.match((await call('POST', '/find', { email: 'lost@x.com' })).data.error, /Too many/);
});

test('find my application without email: every detail must match', async () => {
  const app = await apply('demo@x.com');
  const h = createHandler({ rpc: db.rpc, gateway, siteUrl: 'http://site', mail: async () => '', emailConfigured: false, authUser: async () => null });
  const find = async (body: object) => (await h(new Request('http://x/api/find', { method: 'POST', body: JSON.stringify(body) }))).json();
  const good = { email: 'demo@x.com', dob: '2008-04-02', phone: '+919876543210' };
  assert.equal((await find(good)).matches[0].id, app.id);
  assert.equal((await find({ ...good, dob: '2008-04-03' })).matches.length, 0);
  assert.equal((await find({ ...good, phone: '9876500000' })).matches.length, 0);
  assert.match((await find({ email: 'demo@x.com' })).error, /date of birth/);
});

test('payment confirms once: one roll number and one email despite repeats', async () => {
  const [slot] = await slots();
  const app = await apply('one@x.com');
  const order = await orderFor(app, slot.id);
  const before = mails.length;

  const forged = await call('POST', '/payments/verify', { order_id: order, payment_id: 'pay_1', signature: 'nope' });
  assert.equal(forged.status, 400);
  assert.equal((await webhook(order, 'pay_1', 'evt0', 'wrong')).status, 401);

  assert.equal((await pay(order, 'pay_1')).data.newly_confirmed, true);
  assert.equal((await pay(order, 'pay_1')).data.newly_confirmed, false);
  assert.equal((await webhook(order, 'pay_1', 'evt1')).status, 200);
  assert.equal((await webhook(order, 'pay_1', 'evt1')).data.duplicate, true);
  assert.equal(mails.length, before + 1);
  assert.match(mails.at(-1)!.subject, /INST-2027-000001/);

  const view = (await call('GET', `/applications/${app.id}`, undefined, app.headers)).data;
  assert.equal(view.status, 'confirmed');
  const pdf = await call('GET', `/applications/${app.id}/admit-card`, undefined, app.headers);
  assert.equal(new TextDecoder().decode(pdf.data.slice(0, 4)), '%PDF');
  assert.equal((await call('GET', `/verify/${view.verify_token}`)).data.valid, true);
  assert.equal((await call('GET', `/applications/${app.id}`, undefined, { 'x-access-token': crypto.randomUUID() })).status, 400);
});

test('wrong amount never confirms', async () => {
  const [slot] = await slots();
  const app = await apply('cheap@x.com');
  const r = await pay(await orderFor(app, slot.id), 'pay_cheap', 100);
  assert.equal(r.data.outcome, 'unmatched');
});

test('last seat: held, then expired hold lets another take it, late payer is unmatched', async () => {
  const slot = (await slots())[1];
  await call('POST', '/admin/slot', { id: slot.id, capacity: 1 }, admin);
  const first = await apply('first@x.com');
  const second = await apply('second@x.com');
  const firstOrder = await orderFor(first, slot.id);

  const blocked = await call('POST', `/applications/${second.id}/hold`, { slot_id: slot.id }, second.headers);
  assert.match(blocked.data.error, /full/);

  await db.db.query("update applications set hold_expires_at = now() - interval '1 minute' where id = $1", [first.id]);
  const secondOrder = await orderFor(second, slot.id);
  assert.equal((await pay(secondOrder, 'pay_second')).data.outcome, 'paid');
  const late = await pay(firstOrder, 'pay_first');
  assert.equal(late.data.outcome, 'unmatched');
  assert.equal((await slots())[1].remaining, 0);
});

test('admin: auth, search, export, move, attendance, cancel', async () => {
  assert.equal((await call('GET', '/admin/overview')).status, 401);
  const list = (await call('GET', '/admin/applications?q=one@x.com', undefined, admin)).data;
  assert.equal(list.length, 1);
  const csv = new TextDecoder().decode((await call('GET', '/admin/export?type=candidates', undefined, admin)).data);
  assert.match(csv, /INST-2027-000001/);

  const target = (await slots())[2];
  assert.equal((await call('POST', `/admin/applications/${list[0].id}/move`, { slot_id: target.id }, admin)).status, 200);
  const roll = { roll_number: list[0].roll_number };
  assert.ok(list[0].photo === undefined, 'lists must not carry images');
  assert.equal((await call('POST', '/admin/attendance', roll, admin)).data.already_marked, false);
  assert.equal((await call('POST', '/admin/attendance', roll, admin)).data.already_marked, true);
  assert.equal((await call('POST', `/admin/applications/${list[0].id}/cancel`, { reason: 'Requested' }, admin)).status, 200);
  assert.equal((await call('POST', '/admin/attendance', roll, admin)).status, 400);
  assert.ok((await call('GET', '/admin/overview', undefined, admin)).data.audit.length > 0);

  await db.db.query("update admin_users set role = 'viewer'");
  assert.equal((await call('POST', '/admin/slot', { id: target.id, capacity: 5 }, admin)).status, 403);
});

test('staff can record a fee, edit a candidate and delete unused items', async () => {
  await db.db.query("update admin_users set role = 'admin' where user_id = 'dev-admin'");
  const offline = createHandler({ rpc: db.rpc, gateway: noGateway(), siteUrl: 'http://x', mail: async () => 'ok', emailConfigured: true, authUser: async () => 'dev-admin' });
  const send = async (method: string, path: string, body?: unknown) => {
    const r = await offline(new Request('http://x/api' + path, { method, headers: { authorization: 'Bearer t' }, body: body ? JSON.stringify(body) : undefined }));
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await send('GET', '/exam')).body.online_payments, false);
  const over = (await send('GET', '/admin/overview')).body;
  const cycle = over.cycles[0].id;
  const made = await send('POST', '/admin/slot', { exam_cycle_id: cycle, exam_date: '2027-03-01', session: 'Evening', reporting_time: '4 PM', venue: 'Hall', capacity: 1, status: 'closed' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const slotId = made.body;
  const find = async () => (await send('GET', '/admin/overview')).body.slots.find((s: any) => s.id === slotId);
  assert.equal((await find()).status, 'closed');
  await send('POST', '/admin/slot', { ...(await find()), status: 'open' });

  const app = (await db.rpc('submit_application', { p_data: JSON.stringify({ full_name: 'Offline Person', dob: '2001-01-01', email: 'offline@example.com', phone: '9999999999', address: 'a', qualification: 'q', school: 's', passing_year: 2019, marks: 50 }), p_token: (await passTest("offline@example.com")).token }));
  const early = await send('POST', `/admin/applications/${app.id}/mark-paid`, { method: 'cash', note: 'R1' });
  assert.match(early.body.error, /not chosen an exam date/);
  await db.rpc('hold_slot', { p_id: app.id, p_access: app.access_token, p_slot: slotId });
  assert.match((await send('POST', `/applications/${app.id}/order`)).body.error ?? '', /not open|not found/);
  assert.equal((await send('POST', `/admin/applications/${app.id}/mark-paid`, { method: 'upi', note: 'R1' })).status, 200);
  const view = (await send('GET', `/admin/applications/${app.id}`)).body;
  assert.equal(view.status, 'confirmed');
  assert.ok(view.roll_number);
  assert.equal((await send('POST', `/admin/applications/${app.id}/mark-paid`, { method: 'upi', note: 'R2' })).status, 400);

  await send('POST', `/admin/applications/${app.id}/update`, { ...view, full_name: 'Edited Person', alt_phone: '', gender: '' });
  assert.equal((await send('GET', `/admin/applications/${app.id}`)).body.full_name, 'Edited Person');

  assert.match((await send('POST', '/admin/slot-delete', { id: slotId })).body.error, /linked/);
  const q = (await send('POST', '/admin/question', { exam_cycle_id: cycle, prompt: 'Temp?', options: ['a', 'b'], correct_index: 0, active: false })).body;
  assert.equal((await send('GET', '/admin/overview')).body.questions.find((x: any) => x.id === q).active, false);
  assert.equal((await send('POST', '/admin/question-delete', { id: q })).status, 200);
  assert.equal((await send('POST', '/admin/cycle', { ...over.cycles[0], pass_mark: 99 })).status, 400);
});
