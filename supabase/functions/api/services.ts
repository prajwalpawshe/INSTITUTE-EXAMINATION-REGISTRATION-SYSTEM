// Razorpay, signatures, email text and the admit card PDF.
// Uses only web-standard APIs so it runs in both Node and Deno.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

export type App = Record<string, any>;
export type Mail = { to: string; subject: string; text: string; attachment?: { name: string; bytes: Uint8Array } };
export type Mailer = (mail: Mail) => Promise<string>;
export type Payment = { id: string; order_id: string; amount: number; currency: string; status: string; method?: string };
export type Gateway = {
  mock: boolean;
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  createOrder(amount: number, currency: string, receipt: string): Promise<string>;
  fetchPayment(paymentId: string): Promise<Payment>;
  capture(p: Payment): Promise<Payment>;
};

export async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function signatureMatches(secret: string, message: string, signature: string): Promise<boolean> {
  if (!secret || !signature) return false;
  const expected = await hmacHex(secret, message);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

// No money moves. Used locally, and on a demo deployment before Razorpay is connected.
export function simulatedGateway(): Gateway {
  return {
    mock: true, keyId: 'mock', keySecret: '', webhookSecret: '',
    createOrder: async () => `mock_order_${crypto.randomUUID()}`,
    fetchPayment: async () => { throw new Error('No real gateway in demo mode'); },
    capture: async (p) => p,
  };
}

export function razorpay(keyId: string, keySecret: string, webhookSecret: string): Gateway {
  async function call(path: string, body?: unknown) {
    const res = await fetch('https://api.razorpay.com/v1' + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Basic ' + btoa(`${keyId}:${keySecret}`), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Razorpay ${path} returned ${res.status}: ${await res.text()}`);
    return await res.json();
  }
  return {
    mock: false, keyId, keySecret, webhookSecret,
    createOrder: async (amount, currency, receipt) => (await call('/orders', { amount, currency, receipt })).id,
    fetchPayment: (id) => call(`/payments/${encodeURIComponent(id)}`),
    capture: (p) => call(`/payments/${encodeURIComponent(p.id)}/capture`, { amount: p.amount, currency: p.currency }),
  };
}

export function resendMailer(apiKey: string, from: string): Mailer {
  return async (mail) => {
    const attachments = mail.attachment
      ? [{ filename: mail.attachment.name, content: btoa(Array.from(mail.attachment.bytes, (b) => String.fromCharCode(b)).join('')) }]
      : undefined;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, attachments }),
      });
      if (res.ok) return (await res.json()).id;
      if (res.status !== 429 || attempt >= 2) throw new Error(`Email provider returned ${res.status}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
}

const rupees = (paise: number) => `INR ${(paise / 100).toFixed(2)}`;
export const statusLink = (site: string, a: App) => `${site}/application/${a.id}#key=${a.access_token}`;

export function emailFor(kind: 'confirmation' | 'reminder' | 'date_change' | 'cancelled', a: App, site: string): Mail {
  const schedule = `Date: ${a.exam_date} | Session: ${a.session} | Reporting time: ${a.reporting_time}\nVenue: ${a.venue}`;
  const head = {
    confirmation: [`Examination Registration Confirmed — ${a.roll_number}`, 'Your examination registration and payment have been successfully confirmed.'],
    reminder: [`Exam reminder — ${a.roll_number}`, 'This is a reminder of your upcoming examination.'],
    date_change: [`Your exam schedule has changed — ${a.roll_number}`, 'The institute has changed your exam schedule. Please download your new admit card.'],
    cancelled: [`Registration ${a.status} — ${a.roll_number ?? a.reference}`, `Your registration has been ${a.status}. Reason: ${a.status_reason}`],
  }[kind];
  const lines = [`Dear ${a.full_name},`, '', head[1], '', `Roll Number / Exam ID: ${a.roll_number ?? '-'}`];
  if (kind !== 'cancelled') {
    lines.push(schedule);
    if (kind === 'confirmation') lines.push(`Fee paid: ${rupees(a.paid_paise)} | Payment reference: ${a.payment_id}`);
    lines.push('', a.instructions, '', `Admit card and status: ${statusLink(site, a)}`, '(Keep this link private.)');
  }
  lines.push('', `Contact: ${a.contact_email} / ${a.contact_phone}`, '', 'Regards,', `Examination Team, ${a.institute_name}`);
  return { to: a.email, subject: head[0], text: lines.join('\n') };
}

export async function admitCardPdf(a: App, site: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.06, 0.12, 0.24);
  const rule = rgb(0.72, 0.76, 0.82);
  const white = rgb(1, 1, 1);
  // The built-in PDF fonts only cover Latin characters.
  const clean = (s: unknown) => String(s ?? '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
  let y = 780;
  const text = (s: unknown, x = 50, size = 11, f = font) => page.drawText(clean(s), { x, y, size, font: f, color: navy });
  const wrap = (s: string, size = 10) => {
    let line = '';
    for (const word of clean(s.replace(/\s+/g, ' ')).split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > 495 && line) { text(line, 50, size); y -= size + 4; line = word; } else line = next;
    }
    if (line) { text(line, 50, size); y -= size + 4; }
  };

  const line = (x1: number, y1: number, x2: number, y2: number) =>
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.7, color: rule });
  const box = (x: number, by: number, w: number, h: number) =>
    page.drawRectangle({ x, y: by, width: w, height: h, borderColor: rule, borderWidth: 0.7 });
  // Shrinks long values so they stay inside their cell.
  const fit = (s: unknown, width: number) => Math.min(11, (11 * width) / font.widthOfTextAtSize(clean(s) || '-', 11));

  page.drawRectangle({ x: 0, y: 742, width: 595, height: 100, color: navy });
  page.drawText(clean(a.institute_name), { x: 50, y: 796, size: 20, font: bold, color: white });
  page.drawText(clean(a.exam_title), { x: 50, y: 774, size: 12, font, color: white });
  page.drawText('ADMIT CARD', { x: 455, y: 774, size: 14, font: bold, color: white });

  const rows = [
    ['Roll Number', a.roll_number], ['Candidate', a.full_name], ['Application ref.', a.reference],
    ['Exam date', a.exam_date], ['Session', a.session], ['Reporting time', a.reporting_time], ['Venue', a.venue],
  ];
  const top = 710, h = 28;
  box(50, top - rows.length * h, 360, rows.length * h);
  line(160, top, 160, top - rows.length * h);
  rows.forEach(([label, value], i) => {
    y = top - i * h - 18;
    if (i) line(50, top - i * h, 410, top - i * h);
    text(label, 58, 10, bold);
    text(value, 168, fit(value, 234));
  });
  box(430, 580, 115, 130);
  y = 650; text('Affix recent', 458, 9); y = 638; text('photograph', 460, 9);

  // QR holds only a random verification token, no candidate details.
  const qr = QRCode.create(`${site}/verify/${a.verify_token}`, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, cell = 105 / n, qx = 435, qy = 455;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.modules.get(r, c)) page.drawRectangle({ x: qx + c * cell, y: qy + (n - 1 - r) * cell, width: cell, height: cell, color: navy });
  }
  y = 440; text('Scan to verify', 455, 9);

  y = 410;
  text('Instructions', 50, 13, bold); y -= 8; line(50, y, 545, y); y -= 20;
  wrap(a.instructions);
  y -= 10;
  wrap(`Contact: ${a.contact_email} / ${a.contact_phone}`);

  line(50, 120, 220, 120); line(375, 120, 545, 120);
  y = 105; text("Candidate's signature", 50, 10); text("Invigilator's signature", 375, 10);
  return await doc.save();
}
