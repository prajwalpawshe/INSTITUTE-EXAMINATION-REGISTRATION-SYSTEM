// Production entry point (Supabase Edge Function). Payments here are always real.
import { createClient } from '@supabase/supabase-js';
import { createHandler } from './handler.ts';
import { razorpay, resendMailer } from './services.ts';

declare const Deno: any;
const env = (name: string) => {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing secret ${name}`);
  return v;
};

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

Deno.serve(createHandler({
  async rpc(fn, args) {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw error;
    return data;
  },
  gateway: razorpay(env('RAZORPAY_KEY_ID'), env('RAZORPAY_KEY_SECRET'), env('RAZORPAY_WEBHOOK_SECRET')),
  mail: resendMailer(env('RESEND_API_KEY'), env('EMAIL_FROM')),
  siteUrl: env('SITE_URL').replace(/\/$/, ''),
  async authUser(token) {
    const { data, error } = await db.auth.getUser(token);
    return error ? null : data.user?.id ?? null;
  },
}));
