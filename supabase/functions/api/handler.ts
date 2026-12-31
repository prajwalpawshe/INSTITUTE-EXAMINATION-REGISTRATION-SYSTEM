import { admitCardPdf, emailFor, hmacHex, signatureMatches, statusLink } from './services.ts';
import type { App, Gateway, Mailer } from './services.ts';

export type Deps = {
  rpc(fn: string, args?: Record<string, unknown>): Promise<any>;
  gateway: Gateway;
  mail: Mailer;
  /** False only on a demo without an email provider. */
  emailConfigured: boolean;
  siteUrl: string;
  /** Other addresses the same site is served from. */
  extraOrigins?: string[];
  /** Returns the admin's user id for a valid token, otherwise null. */
  authUser(token: string): Promise<string | null>;
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const bad = (message: string) => new HttpError(400, message);

export function cleanApplication(d: any) {
  const str = (key: string, label: string, max = 200) => {
    const v = String(d?.[key] ?? '').trim();
    if (!v) throw bad(`${label} is required.`);
    if (v.length > max) throw bad(`${label} is too long.`);
    return v;
  };
  const out = {
    full_name: str('full_name', 'Full name', 100),
    dob: str('dob', 'Date of birth', 10),
    gender: String(d?.gender ?? '').slice(0, 20) || null,
    email: str('email', 'Email', 120).toLowerCase(),
    phone: str('phone', 'Mobile number', 15),
    alt_phone: String(d?.alt_phone ?? '').slice(0, 15) || null,
    address: str('address', 'Address', 500),
    qualification: str('qualification', 'Qualification'),
    school: str('school', 'School / college'),
    passing_year: Number(d?.passing_year),
    marks: Number(d?.marks),
  };
  if (!/^[A-Za-z][A-Za-z .'-]*$/.test(out.full_name)) throw bad('Enter your name in English letters, as on your ID.');
  if (!/^\S+@\S+\.\S+$/.test(out.email)) throw bad('Enter a valid email address.');
  if (!/^\+?\d{10,14}$/.test(out.phone)) throw bad('Enter a valid mobile number.');
  const born = Date.parse(out.dob);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.dob) || Number.isNaN(born) || born > Date.now()) throw bad('Enter a valid date of birth.');
  if (!Number.isInteger(out.passing_year) || out.passing_year < 1950 || out.passing_year > 2100) throw bad('Enter a valid passing year.');
  if (d?.marks === '' || !(out.marks >= 0 && out.marks <= 100)) throw bad('Marks must be a percentage from 0 to 100.');
  if (d?.declaration !== true) throw bad('Please accept the declaration.');
  return out;
}

// Accepts a JPEG data URL and returns its base64 body.
export function cleanImage(value: unknown, label: string, maxBytes: number): string {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(value ?? ''));
  if (!m) throw bad(`Upload your ${label}.`);
  if (m[1].length > (maxBytes * 4) / 3) throw bad(`The ${label} image is too large.`);
  if (!m[1].startsWith('/9j/')) throw bad(`The ${label} is not a valid JPEG image.`);
  return m[1];
}

export function toCsv(rows: App[], columns: string[]): string {
  const cell = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  return '\uFEFF' + [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.map(cell).join(',')).join('\r\n');
}

export function createHandler(deps: Deps) {
  const { rpc, gateway, siteUrl } = deps;
  const cors = {
    // The site may live under a path (GitHub Pages); CORS wants the origin only.
    'access-control-allow-origin': new URL(siteUrl).origin,
    'access-control-allow-headers': 'content-type, authorization, apikey, x-access-token, x-client-info',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data ?? { ok: true }), { status, headers: { ...cors, 'content-type': 'application/json' } });
  const file = (body: any, type: string, name: string) =>
    new Response(body, { headers: { ...cors, 'content-type': type, 'content-disposition': `attachment; filename="${name}"` } });

  const pdfFor = async (app: App) => admitCardPdf({ ...app, ...(await rpc('get_application_files', { p_id: app.id })) }, siteUrl);

  async function send(kind: Parameters<typeof emailFor>[0], applicationId: string): Promise<boolean> {
    const app = await rpc('application_view', { p_id: applicationId });
    const mail = emailFor(kind, app, siteUrl);
    try {
      if (kind === 'confirmation' || kind === 'date_change') {
        mail.attachment = { name: `admit-card-${app.roll_number}.pdf`, bytes: await pdfFor(app) };
      }
      const ref = await deps.mail(mail);
      await rpc('log_email', { p_app: applicationId, p_to: app.email, p_template: kind, p_status: 'sent', p_ref: ref });
      return true;
    } catch (e) {
      console.error('email failed', e);
      await rpc('log_email', { p_app: applicationId, p_to: app.email, p_template: kind, p_status: 'failed', p_ref: null });
      return false;
    }
  }

  async function confirm(orderId: string, paymentId: string, amount: number, currency: string, method: string, via: string) {
    const result = await rpc('confirm_payment', {
      p_order: orderId, p_payment: paymentId, p_amount: amount, p_currency: currency, p_method: method, p_via: via,
    });
    // Only the call that actually confirmed sends the email, so repeats are harmless.
    if (result.newly_confirmed) await send('confirmation', result.application_id);
    return result;
  }

  async function admitCard(app: App) {
    if (app.status !== 'confirmed') throw bad('The admit card is available only for confirmed registrations.');
    const pdf = await pdfFor(app);
    await rpc('record_admit_card', { p_app: app.id });
    return file(pdf, 'application/pdf', `admit-card-${app.roll_number}.pdf`);
  }

  async function webhook(req: Request) {
    const raw = await req.text();
    if (!(await signatureMatches(gateway.webhookSecret, raw, req.headers.get('x-razorpay-signature') ?? ''))) {
      throw new HttpError(401, 'Bad signature');
    }
    const event = JSON.parse(raw);
    const eventId = req.headers.get('x-razorpay-event-id') ?? (await hmacHex(gateway.webhookSecret, raw));
    if (await rpc('webhook_seen', { p_event: eventId })) return json({ duplicate: true });
    const p = event.payload?.payment?.entity;
    if (event.event === 'payment.captured' || event.event === 'order.paid') {
      await confirm(p.order_id, p.id, p.amount, p.currency, p.method ?? '', 'webhook');
    } else if (event.event === 'payment.failed') {
      await rpc('fail_payment', { p_order: p.order_id });
    } else if (event.event === 'refund.processed') {
      // Partial refunds leave the registration in place.
      if (p.amount_refunded >= p.amount) await rpc('refund_payment', { p_payment: p.id });
    }
    // Recorded only after success, so Razorpay retries anything that failed.
    await rpc('webhook_record', { p_event: eventId });
    return json({ ok: true });
  }

  async function admin(req: Request, url: URL, parts: string[], body: any) {
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '');
    const user = token ? await deps.authUser(token) : null;
    const role = user ? await rpc('admin_role', { p_user: user }) : null;
    if (!role) throw new HttpError(401, 'Admin sign-in required.');
    if (req.method !== 'GET' && role !== 'admin') throw new HttpError(403, 'Your account is read-only.');
    const [what, id, action] = parts;
    const q = (k: string) => url.searchParams.get(k) ?? '';
    const listApps = () => rpc('admin_applications', { p_search: q('q'), p_slot: q('slot') || null, p_status: q('status') });

    if (req.method === 'GET') {
      if (what === 'overview') {
        return json({ ...(await rpc('admin_overview')), email_enabled: deps.emailConfigured, online_payments: !gateway.offline });
      }
      if (what === 'applications' && id) {
        const app = await rpc('admin_application', { p_id: id });
        if (!app) throw new HttpError(404, 'Application not found.');
        return json({ ...app, ...(await rpc('get_application_files', { p_id: id })) });
      }
      if (what === 'applications') return json(await listApps());
      if (what === 'payments') return json(await rpc('admin_payments', { p_status: q('status') }));
      if (what === 'export') {
        await rpc('admin_log', { p_admin: user, p_action: 'export', p_ref: q('type'), p_summary: url.search });
        const columns = {
          candidates: ['roll_number', 'reference', 'status', 'full_name', 'dob', 'gender', 'email', 'phone', 'qualification', 'school', 'passing_year', 'marks', 'exam_date', 'session', 'venue'],
          attendance: ['roll_number', 'full_name', 'exam_date', 'session', 'venue', 'attended_at'],
          payments: ['created_at', 'reference', 'roll_number', 'email', 'order_id', 'payment_id', 'amount_paise', 'currency', 'status', 'method', 'note'],
        }[q('type')];
        if (!columns) throw bad('Unknown export.');
        let rows: App[] = q('type') === 'payments' ? await rpc('admin_payments', { p_status: q('status') }) : await listApps();
        if (q('type') === 'attendance') rows = rows.filter((r) => r.status === 'confirmed');
        return file(toCsv(rows, columns), 'text/csv; charset=utf-8', `${q('type')}.csv`);
      }
    } else {
      if (what === 'cycle') {
        if (Number(body.pass_mark) > Number(body.question_count)) throw bad('The pass mark cannot be more than the questions per test.');
        return json(await rpc('admin_save_cycle', { p_admin: user, p_data: body }));
      }
      if (what === 'slot-delete') return json(await rpc('admin_delete_slot', { p_admin: user, p_id: body.id }));
      if (what === 'question-delete') return json(await rpc('admin_delete_question', { p_admin: user, p_id: body.id }));
      if (what === 'slot') return json(await rpc('admin_save_slot', { p_admin: user, p_data: body }));
      if (what === 'question') return json(await rpc('admin_save_question', { p_admin: user, p_data: body }));
      if (what === 'attendance') {
        const app = await rpc('admin_attendance', { p_admin: user, p_roll: body.roll_number, p_slot: body.slot_id || null });
        return json({ ...app, ...(await rpc('get_application_files', { p_id: app.id })) });
      }
      if (what === 'remind') {
        const rows: App[] = await rpc('admin_applications', { p_slot: body.slot_id, p_status: 'confirmed' });
        let sent = 0;
        for (const r of rows) if (await send('reminder', r.id)) sent++;
        await rpc('admin_log', { p_admin: user, p_action: 'remind', p_ref: body.slot_id, p_summary: `${sent}/${rows.length} sent` });
        return json({ sent, failed: rows.length - sent });
      }
      if (what === 'applications' && id) {
        if (action === 'update') {
          const data = cleanApplication({ ...body, declaration: true });
          return json(await rpc('admin_update_candidate', { p_admin: user, p_id: id, p_data: data }));
        }
        if (action === 'mark-paid') {
          const method = ['cash', 'upi', 'bank', 'cheque'].includes(body.method) ? body.method : 'cash';
          await rpc('admin_mark_paid', { p_admin: user, p_id: id, p_method: method, p_note: String(body.note ?? '').slice(0, 100) });
          return json({ emailed: await send('confirmation', id) });
        }
        if (action === 'move') {
          await rpc('admin_move', { p_admin: user, p_id: id, p_slot: body.slot_id });
          return json({ emailed: await send('date_change', id) });
        }
        if (action === 'cancel') {
          await rpc('admin_cancel', { p_admin: user, p_id: id, p_reason: body.reason });
          return json({ emailed: await send('cancelled', id) });
        }
        if (action === 'resend') {
          const app = await rpc('application_view', { p_id: id });
          if (app?.status !== 'confirmed') throw bad('Only confirmed candidates have a confirmation email.');
          await rpc('admin_log', { p_admin: user, p_action: 'resend', p_ref: app.reference, p_summary: app.email });
          return json({ emailed: await send('confirmation', id) });
        }
        if (action === 'admit-card') {
          const app = await rpc('application_view', { p_id: id });
          if (!app) throw new HttpError(404, 'Application not found.');
          return admitCard(app);
        }
      }
    }
    throw new HttpError(404, 'Not found');
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.replace(/^.*?\/api(?=\/|$)/, '').split('/').filter(Boolean);
    const [a, b, c] = parts;
    const is = (method: string, pattern: string) =>
      req.method === method && new RegExp(`^${pattern.replace(/:id/g, '[^/]+')}$`).test(parts.join('/'));

    if (is('POST', 'webhooks/razorpay')) return webhook(req); // needs the raw body
    let body: any = {};
    if (req.method === 'POST') {
      const raw = await req.text();
      // Only the registration form carries images.
      if (raw.length > (parts.join('/') === 'applications' ? 300_000 : 50_000)) throw new HttpError(413, 'Request too large.');
      try { body = raw ? JSON.parse(raw) : {}; } catch { throw bad('Invalid request.'); }
    }
    if (a === 'admin') return admin(req, url, parts.slice(1), body);

    if (is('GET', 'exam')) return json({ ...(await rpc('get_public_exam')), online_payments: !gateway.offline, email_enabled: deps.emailConfigured });
    if (is('POST', 'test/start')) {
      if (!/^\S+@\S+\.\S+$/.test(String(body.email ?? ''))) throw bad('Enter a valid email address.');
      return json(await rpc('start_test', { p_email: body.email }));
    }
    if (is('POST', 'test/submit')) return json(await rpc('submit_test', { p_attempt: body.attempt_id, p_answers: body.answers ?? {} }));
    if (is('POST', 'applications')) {
      return json(await rpc('save_application', {
        p_data: cleanApplication(body.data), p_token: body.token || null,
        p_photo: cleanImage(body.photo, 'photograph', 120_000), p_signature: cleanImage(body.signature, 'signature', 60_000),
      }));
    }
    if (is('GET', 'find')) return json({ by_email: deps.emailConfigured });
    if (is('POST', 'find')) {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('Enter a valid email address.');
      if (!deps.emailConfigured) {
        // No way to email a link, so all three details have to match.
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.dob)) || !/^\+?\d{10,14}$/.test(String(body.phone))) {
          throw bad('Enter your date of birth and mobile number.');
        }
        return json({ matches: await rpc('find_applications', { p_email: email, p_dob: body.dob, p_phone: body.phone }) });
      }
      // The link goes only to the inbox, and the reply never says whether one exists.
      const found: App[] = await rpc('find_applications', { p_email: email });
      if (found.length) {
        const links = found.map((a) => `${a.roll_number ?? a.reference} (${a.status.replace('_', ' ')})\n${statusLink(siteUrl, a)}`);
        let status = 'sent', ref: string | null = null;
        try {
          ref = await deps.mail({ to: email, subject: 'Your examination application link',
            text: ['Here is your application link. Keep it private.', '', ...links, '', 'If you did not ask for this, ignore this email.'].join('\n') });
        } catch (e) {
          console.error('email failed', e);
          status = 'failed';
        }
        await rpc('log_email', { p_app: found[0].id, p_to: email, p_template: 'find_link', p_status: status, p_ref: ref });
      }
      return json({ sent: true });
    }
    if (is('GET', 'verify/:id')) return json(await rpc('verify_admit', { p_token: b }));

    if (a === 'applications' && b) {
      const access = { p_id: b, p_access: req.headers.get('x-access-token') || null };
      const app = await rpc('get_application', access); // also the authorisation check
      if (is('GET', 'applications/:id')) return json(app);
      if (is('GET', 'applications/:id/admit-card')) return admitCard(app);
      if (req.method === 'POST' && c === 'hold') return json(await rpc('hold_slot', { ...access, p_slot: body.slot_id }));
      if (req.method === 'POST' && c === 'order') {
        if (!['pending_payment', 'processing', 'failed'].includes(app.status)) throw bad('This application cannot be paid.');
        if (!app.hold_expires_at || Date.parse(app.hold_expires_at) <= Date.now()) throw bad('Your seat hold expired. Select the date again.');
        const orderId = await gateway.createOrder(app.fee_paise, app.currency, app.reference);
        await rpc('record_order', { p_id: b, p_order: orderId, p_amount: app.fee_paise, p_currency: app.currency });
        return json({
          order_id: orderId, amount: app.fee_paise, currency: app.currency, key_id: gateway.keyId, mock: gateway.mock,
          name: app.institute_name, description: app.exam_title, prefill: { name: app.full_name, email: app.email, contact: app.phone },
        });
      }
    }

    if (is('POST', 'payments/verify')) {
      const { order_id, payment_id, signature } = body;
      if (!(await signatureMatches(gateway.keySecret, `${order_id}|${payment_id}`, String(signature ?? '')))) {
        throw bad('Payment signature could not be verified.');
      }
      let p = await gateway.fetchPayment(payment_id);
      if (p.order_id !== order_id) throw bad('Payment does not belong to this order.');
      if (p.status === 'authorized') p = await gateway.capture(p);
      if (p.status !== 'captured') return json({ outcome: 'processing' });
      return json(await confirm(order_id, p.id, p.amount, p.currency, p.method ?? '', 'checkout'));
    }
    // Simulated gateway for local development only.
    if (is('POST', 'payments/mock') && gateway.mock) {
      if (body.outcome !== 'success') {
        await rpc('fail_payment', { p_order: body.order_id });
        return json({ outcome: 'failed' });
      }
      const paymentId = `mock_pay_${crypto.randomUUID()}`;
      return json(await confirm(body.order_id, paymentId, body.amount, 'INR', 'mock', 'mock'));
    }
    throw new HttpError(404, 'Not found');
  }

  const allowed = new Set((deps.extraOrigins ?? []).map((u) => new URL(u).origin));

  async function respond(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    try {
      return await route(req);
    } catch (e: any) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      const message = String(e?.message ?? '');
      if (message.startsWith('APP:')) return json({ error: message.slice(4) }, 400);
      // Bad ids, dates or numbers, missing fields, duplicates.
      if (/^(22|23)/.test(String(e?.code ?? ''))) return json({ error: 'Some of the details are invalid or already in use.' }, 400);
      console.error(e);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  }

  return async (req: Request): Promise<Response> => {
    const res = await respond(req);
    const origin = req.headers.get('origin');
    if (origin && allowed.has(origin)) res.headers.set('access-control-allow-origin', origin);
    res.headers.set('vary', 'origin');
    return res;
  };
}
