// Production entry point (Supabase Edge Function).
// Payments are real unless PAYMENT_MODE=demo is set AND no Razorpay key exists.
import { createClient } from '@supabase/supabase-js';
import { createHandler } from './handler.ts';
import { razorpay, resendMailer, simulatedGateway } from './services.ts';

declare const Deno: any;
const env = (name: string) => {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing secret ${name}`);
  return v;
};

const demo = Deno.env.get('PAYMENT_MODE') === 'demo' && !Deno.env.get('RAZORPAY_KEY_ID');
const emailOff = demo && !Deno.env.get('RESEND_API_KEY');

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

Deno.serve(createHandler({
  async rpc(fn, args) {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw error;
    return data;
  },
  gateway: demo ? simulatedGateway()
    : razorpay(env('RAZORPAY_KEY_ID'), env('RAZORPAY_KEY_SECRET'), env('RAZORPAY_WEBHOOK_SECRET')),
  mail: emailOff ? async () => { throw new Error('Email is not configured'); }
    : resendMailer(env('RESEND_API_KEY'), env('EMAIL_FROM')),
  emailConfigured: !emailOff,
  extraOrigins: (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((v: string) => v.trim()).filter(Boolean),
  siteUrl: env('SITE_URL').replace(/\/$/, ''),
  async authUser(token) {
    const { data, error } = await db.auth.getUser(token);
    return error ? null : data.user?.id ?? null;
  },
}));
