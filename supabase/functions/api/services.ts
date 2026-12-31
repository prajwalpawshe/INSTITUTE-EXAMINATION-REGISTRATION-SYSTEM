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
  /** No payment provider yet: staff record fees by hand. */
  offline?: boolean;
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

// Used until Razorpay keys are added. It cannot take or confirm a payment.
export function noGateway(): Gateway {
  const closed = async (): Promise<never> => { throw new Error('APP:Online payment is not open yet.'); };
  return { mock: false, offline: true, keyId: '', keySecret: '', webhookSecret: '', createOrder: closed, fetchPayment: closed, capture: closed };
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
  const contact = [a.contact_email, a.contact_phone].filter(Boolean).join(' / ');
  lines.push('', ...(contact ? [`Contact: ${contact}`, ''] : []), 'Regards,', `Examination Team, ${a.institute_name}`);
  return { to: a.email, subject: head[0], text: lines.join('\n') };
}

export async function admitCardPdf(a: App, site: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Admit Card ${a.roll_number}`);
  let page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.CourierBold);
  const navy = rgb(0.06, 0.12, 0.24);
  const blue = rgb(0.11, 0.31, 0.85);
  const gold = rgb(0.96, 0.74, 0.22);
  const grey = rgb(0.4, 0.45, 0.53);
  const rule = rgb(0.78, 0.81, 0.87);
  const tint = rgb(0.95, 0.96, 0.99);
  const white = rgb(1, 1, 1);
  const L = 40, R = 555, W = R - L;

  // The built-in PDF fonts only cover Latin characters.
  const clean = (v: unknown) => String(v || '-').replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
  const text = (v: unknown, x: number, y: number, size = 10, f = font, color = navy) =>
    page.drawText(clean(v), { x, y, size, font: f, color });
  // Shrinks a value so it stays inside its cell.
  const fit = (v: unknown, x: number, y: number, width: number, size = 11, f = font, color = navy) =>
    text(v, x, y, Math.min(size, (size * width) / f.widthOfTextAtSize(clean(v), size)), f, color);
  const centre = (v: unknown, mid: number, y: number, size: number, f = font, color = navy) =>
    text(v, mid - f.widthOfTextAtSize(clean(v), size) / 2, y, size, f, color);
  const rect = (x: number, y: number, width: number, height: number, fill?: ReturnType<typeof rgb>) =>
    page.drawRectangle({ x, y, width, height, color: fill, borderColor: fill ? undefined : rule, borderWidth: fill ? 0 : 0.8 });
  const line = (x1: number, y1: number, x2: number, y2: number, color = rule, thickness = 0.8) =>
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness });
  const wrap = (v: string, width: number, size: number) => {
    const out: string[] = [];
    let current = '';
    for (const word of clean(v).split(' ')) {
      const next = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(next, size) > width) { out.push(current); current = word; } else current = next;
    }
    return current ? [...out, current] : out;
  };
  const heading = (title: string, y: number) => {
    rect(L, y, 4, 13, blue);
    text(title.toUpperCase(), L + 11, y + 3, 10.5, bold);
    line(L, y - 6, R, y - 6);
  };
  const cell = (label: string, value: unknown, x: number, y: number, width: number) => {
    text(label.toUpperCase(), x, y, 7.5, bold, grey);
    fit(value, x, y - 16, width, 11.5, bold);
  };

  // Header
  rect(0, 752, 595, 90, navy);
  rect(0, 748, 595, 4, gold);
  fit(a.institute_name, L, 802, 360, 21, bold, white);
  fit(a.exam_title, L, 781, 360, 12, font, white);
  fit([a.contact_email, a.contact_phone].filter(Boolean).join("  |  "), L, 764, 360, 8.5, font, rgb(0.72, 0.79, 0.92));
  rect(430, 779, 125, 34, white);
  centre('ADMIT CARD', 492.5, 791, 13, bold);

  // Roll number band, then candidate details beside the photograph
  rect(L, 676, 383, 52, tint);
  rect(L, 676, 4, 52, blue);
  text('ROLL NUMBER / EXAM ID', L + 16, 712, 8, bold, grey);
  fit(a.roll_number, L + 16, 687, 350, 22, mono, blue);

  cell('Candidate name', a.full_name, L, 653, 370);
  line(L, 627, L + 383, 627);
  cell('Application reference', a.reference, L, 611, 180);
  cell('Mobile number', a.phone, L + 200, 611, 180);
  line(L, 585, L + 383, 585);
  cell('Email address', a.email, L, 569, 370);

  // Draws an uploaded image centred inside a box; false if missing or unreadable.
  const picture = async (data: string | undefined, x: number, y: number, width: number, height: number) => {
    if (!data) return false;
    try {
      const img = await doc.embedJpg(`data:image/jpeg;base64,${data}`);
      const size = img.scaleToFit(width, height);
      page.drawImage(img, { x: x + (width - size.width) / 2, y: y + (height - size.height) / 2, ...size });
      return true;
    } catch (e) {
      console.error('could not embed image', e);
      return false;
    }
  };
  rect(438, 599, 117, 129);
  if (!(await picture(a.photo, 440, 601, 113, 125))) {
    centre('Affix recent', 496.5, 668, 8.5, font, grey);
    centre('passport photograph', 496.5, 656, 8.5, font, grey);
  }
  rect(438, 545, 117, 46);
  await picture(a.signature, 442, 559, 109, 29);
  centre("Candidate's signature", 496.5, 550, 7.5, font, grey);

  // Schedule
  heading('Examination schedule', 516);
  const date = new Date(`${a.exam_date}T00:00:00Z`);
  const longDate = Number.isNaN(date.getTime()) ? a.exam_date
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const weekday = Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  [['Exam date', longDate, weekday], ['Session', a.session, ''], ['Reporting time', a.reporting_time, 'Do not arrive late']]
    .forEach(([label, value, note], i) => {
      const x = L + i * (W / 3);
      rect(x, 442, W / 3, 60);
      text(String(label).toUpperCase(), x + 12, 487, 7.5, bold, grey);
      fit(value, x + 12, 468, W / 3 - 24, 14, bold);
      if (note) text(note, x + 12, 452, 8.5, font, grey);
    });

  // Venue and verification code
  rect(L, 330, 383, 112);
  text('EXAM CENTRE', L + 12, 424, 7.5, bold, grey);
  wrap(String(a.venue), 328, 13).slice(0, 4).forEach((part, i) => text(part, L + 12, 404 - i * 17, 13, bold));
  rect(L + 383, 330, W - 383, 112);
  // QR holds only a random verification token, no candidate details.
  const qr = QRCode.create(`${site}/verify/${a.verify_token}`, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, size = 86 / n, qx = 423 + (132 - 86) / 2, qy = 348;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.modules.get(r, c)) rect(qx + c * size, qy + (n - 1 - r) * size, size, size, navy);
  }
  centre('Scan to verify', 489, 336, 7.5, font, grey);

  // Instructions: one numbered item per line or sentence, continuing on a new page if long.
  heading('Instructions to candidates', 302);
  const items = String(a.instructions || '').split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).map((v) => v.trim()).filter(Boolean);
  items.push('Carry a printed copy of this admit card to the exam centre.');
  let y = 278;
  items.forEach((item, i) => {
    const parts = wrap(item, W - 24, 9.5);
    parts.forEach((part, j) => {
      if (y < 118) { page = doc.addPage([595, 842]); y = 790; }
      if (j === 0) text(`${i + 1}.`, L, y, 9.5, bold);
      text(part, L + 20, y, 9.5);
      y -= 14;
    });
    y -= 3;
  });

  // Signatures and footer, on the last page
  [["Candidate (sign at the centre)", L], ['Invigilator', 232], ['Controller of Examinations', 424]].forEach(([label, x]) => {
    line(Number(x), 76, Number(x) + 131, 76, navy);
    centre(label, Number(x) + 65.5, 63, 8, font, grey);
  });
  line(L, 46, R, 46);
  fit(`Application ${a.reference}  |  Valid only with an original photo ID`, L, 32, W, 7.5, font, grey);
  return await doc.save();
}
