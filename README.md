# Institute Examination Registration System

Screening test → registration → date selection → Razorpay payment → Roll Number → email and admit card, plus an admin dashboard.
Built with React + Vite and Supabase (Postgres, Auth, one Edge Function).

## Run locally (no accounts needed)

Needs Node 24 or newer.

```bash
npm install
npm run dev:api    # terminal 1
npm run dev:web    # terminal 2, then open http://localhost:5173
```

- Admin: http://localhost:5173/admin, password `admin123`.
- Payments are simulated. Emails and admit cards are written to `.dev/outbox`.
- Data is kept in `.dev/db`. Delete `.dev` to start again.
- `npm test` runs the API tests.

## Layout

| Path | Contents |
| --- | --- |
| `supabase/migrations` | Tables and all booking, payment and admin rules (SQL) |
| `supabase/functions/api` | API, Razorpay, email, admit card PDF |
| `server` | Local server using PGlite |
| `src` | React front end |

## Deploy

1. Create a Supabase project, then edit `supabase/seed.sql` with the real exam details and questions.
2. Install the Supabase CLI, then run `supabase link` and `supabase db push`. Run the edited `seed.sql` in the SQL editor.
3. Set the secrets listed in `.env.example` with `supabase secrets set NAME=value`. Start with Razorpay **test** keys.
4. `supabase functions deploy api`
5. In Razorpay, add a webhook to `https://<project>.supabase.co/functions/v1/api/webhooks/razorpay` using the same
   webhook secret, for `payment.captured`, `order.paid`, `payment.failed` and `refund.processed`.
6. Create the admin in Supabase Auth, turn off public sign-ups, then run
   `insert into admin_users values ('<auth user id>', 'admin');` (`viewer` is read-only).
7. Set `VITE_API_URL=https://<project>.supabase.co/functions/v1/api`, `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY`, run `npm run build`, and host `dist` over HTTPS with all paths rewritten to `index.html`.

## Behaviour to know

- A failed payment keeps the seat until the hold expires, so the candidate can retry.
- A payment that arrives after the seat is gone, or with the wrong amount, is marked **unmatched**. No Roll Number is
  issued and the candidate is not emailed, so check the Payments tab and refund these.
- Exports are CSV, which opens in Excel.

## Before launch

- Test the deployed function with Razorpay test mode and real email delivery. Neither has been run yet.
- Candidate photos and signatures are stored in the database; delete them under your retention policy.
- Not built: other document uploads, rate limiting or CAPTCHA, email ownership (OTP) check, admin MFA,
  email bounce tracking, seat or room allocation, separate payment receipt, and creating a second exam cycle from the dashboard.
- Without an email check, someone can get extra screening attempts by using other addresses.
- Confirm the exam rules, fee and refund policy, privacy notice, dates, capacity and Roll Number format. All seeded values are samples.

## Demo on GitHub Pages (no Razorpay yet)

1. Set the Edge Function secrets `PAYMENT_MODE=demo` and `SITE_URL=https://<user>.github.io/<repo>`, then deploy the function.
2. Put `VITE_API_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.production.local`.
3. Run `npm run deploy:pages`.

In demo mode anyone can "pay" without money and no email is sent. To go live, delete `PAYMENT_MODE`, add the
Razorpay and Resend secrets, redeploy, and clear the demo registrations.
