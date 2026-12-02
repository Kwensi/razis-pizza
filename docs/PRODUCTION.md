# Demo mode vs. production

The app ships in **demo mode**: a static site (GitHub Pages) with no server. It is
fully usable by a small restaurant that takes orders on WhatsApp, but it has hard
limits you should understand before relying on it.

## What demo mode does and does not do

| Area | Demo mode (today, free) | Why it matters |
|---|---|---|
| Customer ordering | ✅ Fully working. Cart, pricing, promotions, checkout and WhatsApp hand-off all run in the browser. | Orders arrive as WhatsApp messages, which is the real source of truth. |
| Prices | Calculated in the customer's browser from the published menu. | A technical customer could edit the message before sending. **Always check the total** (or tap the staff link, which re-prices the order from *your* menu). |
| Orders in the dashboard | Stored in IndexedDB in **one browser**. Orders appear if placed on that device, or if staff tap the "Staff: tap to add to dashboard" link in the WhatsApp message. | Customer phones never sync to your tablet. Two staff tablets don't share orders. Clearing browser data deletes them. |
| Menu / settings edits | Saved in the admin's browser until you **publish** `catalog.json` (Admin → Settings → Export, then upload to `public/` in GitHub). | Edits are invisible to customers until published. |
| Admin login | A PIN compared against a SHA-256 hash in the published config. | **Not security.** Anyone can read the site's JavaScript or skip the check. It only keeps casual visitors out. Never store anything secret in demo mode. |
| Payments | Instructions only (cash, Mobile Money, bank). Never marked "paid". | A payment is only real when *you* see it in your MoMo/bank account. |

**Verdict:** demo mode is fine for launch if WhatsApp is your order book and one
device runs the dashboard. Move to production when you need shared order
history, several staff devices, real logins or online payments.

## Production mode: the Supabase back end (built in)

The back end is part of the app. **Setup steps: [BACKEND-SETUP.md](BACKEND-SETUP.md).**
Set two GitHub repository variables (`SUPABASE_URL`, `SUPABASE_KEY`) and redeploy;
without them the site stays in demo mode.

```
Customer phone ──fetch, publishable key──▶ place_order / order_status (SQL functions)
                                         ▶ catalog (read-only)
Staff browser ──email login (Supabase Auth)──▶ orders (read, live updates), set_order_status,
                                               publish_catalog, staff management, menu-photos
```

| Piece | Where |
|---|---|
| Tables, row-level security, functions, storage bucket | `supabase/migrations/0001_backend.sql` (tested in `src/test/backend-sql.test.ts`) |
| Customer side (menu, outbox, tracking), no Supabase library | `src/lib/backend.ts` |
| Staff side (auth, orders, realtime, photos, staff) | `src/admin/staffBackend.ts`, `src/admin/useOrders.ts`, `src/admin/StaffAdmin.tsx` |
| Keep-alive ping (free projects pause after 7 idle days) | `.github/workflows/keep-supabase-awake.yml` |

**How prices stay honest without a server function:** the browser sends its
cart *choices* (ids) alongside its own figures. Staff see a banner comparing the
customer's total with the live menu, and the first status change saves the menu's
re-priced lines (`repriceOrder` in `src/lib/orders.ts`) and marks the order verified.
Customers only see a total after it is verified.

**Limits worth knowing:** `place_order` allows 5 orders per phone per 10 minutes and
60 per minute overall. Menu publishing rejects stale edits (`catalog_conflict`) so
two staff can't overwrite each other silently. Customers' order tracking polls every
20 seconds while the order page is open; staff get Realtime push updates.

### 4. Payments later

Mobile Money gateways (Paystack, Hubtel, Flutterwave) and Stripe charge per
transaction (no monthly fee on their basic plans). Integrate them **only** through an
edge function plus a verified webhook that marks `orders.payment_status = 'paid'`.
Never mark an order paid from the browser.

## Production-readiness checklist

- [ ] Replace every `[INSERT …]` value in `src/config/restaurant.ts`
- [ ] Real WhatsApp Business number set and tested end-to-end from a phone
- [ ] `siteUrl` set to the live URL (SEO tags, sitemap)
- [ ] Real menu, prices and your own photos (the bundled Unsplash photos are free to use but are not your food)
- [ ] Admin PIN changed from 1234 and `catalog.json` published
- [ ] Opening hours, delivery zones, fees and minimums confirmed
- [ ] Mobile Money / bank details double-checked
- [ ] Test order placed from an iPhone (Safari) and an Android (Chrome); app installed on both
- [ ] Staff know to verify totals and payments before accepting orders
- [ ] Privacy notice added if required in your country (customer names, phones and addresses are processed)
- [ ] For multi-device admin / online payments: Supabase setup above, service-role key only in function secrets
