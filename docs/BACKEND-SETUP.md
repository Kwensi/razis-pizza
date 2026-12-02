# Turning on the back end (Supabase, free)

The website works without a back end: orders go to WhatsApp and staff edits stay on
one device. Turning on the back end adds:

- **Every order saved in one place.** The staff dashboard shows new orders the moment
  they arrive, on any phone or tablet, with a beep. WhatsApp still works as before.
- **Menu and price changes go live straight away** for every customer, including photos.
- **Real staff logins.** Each person has their own email and password. The owner
  decides who gets in.
- **Customers can follow their order** live: Received → Confirmed → In the oven →
  On the way / Ready → Delivered.

It takes about 15 minutes, and Supabase's free plan is enough for a single restaurant.

---

## 1. Create the Supabase project

1. Go to **https://supabase.com**, click **Start your project** and sign up (a GitHub
   login works).
2. Click **New project**.
   - Name: `razis-pizza`
   - Database password: click **Generate a password**. You won't need it again, but
     keep it somewhere safe.
   - Region: **West EU (Ireland)**, or the closest to Ghana that is offered.
3. Wait about 2 minutes while the project is created.

## 2. Create the database

1. In the left menu open **SQL Editor** → **New query**.
2. Open [`supabase/migrations/0001_backend.sql`](../supabase/migrations/0001_backend.sql)
   on GitHub, click **Copy raw file**, paste it into the editor and click **Run**.
3. You should see **Success. No rows returned**. (Running it again later is harmless.)

## 3. Two settings in Supabase

1. **Authentication → URL Configuration**: set **Site URL** to
   `https://kwensi.github.io/razis-pizza/` and click Save. Links in staff emails will
   then open the website.
2. **Authentication → Sign In / Providers → Email**: leave **Confirm email** turned
   **on**. This is what stops someone else using a staff member's email address.

## 4. Connect the website

1. In Supabase open **Project Settings → API Keys** (older projects: **Project
   Settings → API**) and copy:
   - the **Project URL**, which looks like `https://abcdefgh.supabase.co`;
   - the **publishable** key (`sb_publishable_…`). On older projects this is the
     **anon public** key.

   ⚠️ **Never** copy the `secret` / `service_role` key anywhere. The website doesn't
   need it.
2. On GitHub open the repository → **Settings → Secrets and variables → Actions →
   Variables** tab → **New repository variable**, and add two variables:
   - `SUPABASE_URL` = the Project URL
   - `SUPABASE_KEY` = the publishable key
3. Open **Actions → Deploy to GitHub Pages → Run workflow**. After about 2 minutes the
   live site uses the back end.

## 5. Become the owner

1. Open `https://kwensi.github.io/razis-pizza/#/admin` (the **Staff login** link at
   the bottom of the site).
2. Tap **New staff member? Create an account**, enter your email and a password, and
   confirm the email Supabase sends you.
3. Sign in. Because nobody is set up yet, you'll see **Set up Razi's Pizza** → tap
   **Yes, I'm the owner**. This also puts the current menu online.

Only the very first person can do this. Do it straight after connecting the site.

## 6. Add staff

1. Go to **Staff** in the dashboard (owners only), type the person's email and tap **Add**.
2. Ask them to open the staff page, tap **Create an account** with that same email,
   and confirm the email they receive. They're in as soon as they sign in.
3. Remove someone at any time with the bin icon. They lose access immediately.

Forgotten password? In Supabase open **Authentication → Users**, find the person and
choose **Send password recovery**, or remove them and add them again.

---

## Daily use

- **Keep the dashboard open** on the counter phone or tablet. New orders beep and pop
  up. Tap **Turn on alerts** once to also get phone notifications while the browser is
  open.
- **Check the price banner on new orders.** Customers' phones calculate prices
  themselves, so each new order shows either **Total matches your menu** or a warning
  with the correct price. When you change the status (for example to *Accepted*), your
  menu's price is saved, and that's what the customer sees.
- **Change the status** as the order moves along. The customer's order page updates
  by itself.
- **Menu → On/off switches** take effect for customers immediately. Use them for
  items that have sold out.
- **Settings → Download backup** now and then. **Restore backup** puts a saved menu back.

## Good to know

- **Free plan limits:** 500 MB of database (hundreds of thousands of orders) and 1 GB
  of photos. A free project **pauses after 7 days with no activity**. The repository
  includes a small job (*Keep Supabase awake*) that reads the menu every 3 days so this
  doesn't happen. If it ever is paused, open the Supabase dashboard and click
  **Restore**.
- **If the back end is down,** customers can still order: the order goes to WhatsApp
  as before, and their phone keeps retrying the back end until it gets through.
- **Turning it off:** delete the two GitHub variables and run the deploy again. The
  site goes back to WhatsApp-only demo mode.
- **Security:** customers can only *add* orders and read *their own* order's status
  (using a secret only their phone has). They can never list other orders. Only
  signed-in staff can see orders or change the menu, and only owners can manage staff.
  These rules are enforced by the database itself, not just the website.
