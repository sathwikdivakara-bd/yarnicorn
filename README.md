# 🧶 YARNICORN: handmade crochet shop

Plain HTML/CSS/JS frontend, one Netlify Function (`/api/*`), Netlify Blobs database, Razorpay payments.
The shop (`/`) and admin (`/admin.html`) use the same live API.

## Project layout
```
netlify.toml
package.json
netlify/functions/api.mjs   ← the whole backend
public/index.html, styles.css, app.js     ← customer shop
public/admin.html, admin.js               ← admin dashboard
```

## Run locally
```bash
npm install
npx netlify login
npx netlify link          # or: npx netlify init (links/creates a site)
npx netlify dev           # opens http://localhost:8888
```
Create a `.env` file in the project root (see `.env.example`):
```
ADMIN_PASSWORD=choose-a-strong-password
TOKEN_SECRET=a-long-random-string
RAZORPAY_KEY_ID=rzp_test_xxxxxxxx
RAZORPAY_KEY_SECRET=xxxxxxxx
RAZORPAY_WEBHOOK_SECRET=xxxxxxxx
```
Leave the two Razorpay lines out to test the UPI/WhatsApp fallback flow.

## Deploy
> **Important:** drag-and-drop deploys on Netlify do **NOT** run Netlify Functions. The shop would load but `/api/*` would fail. Deploy through **GitHub** or the **Netlify CLI**.

**Option A: Vercel**
1. Import this GitHub repo into Vercel and set the Output Directory to `public` (also configured in `vercel.json`).
2. In Vercel Storage, create a **private Blob** store and connect it to this project for Production and Preview. This supplies the OIDC credentials used for persistent products, orders, settings and photos.
3. Add `ADMIN_PASSWORD`, `TOKEN_SECRET`, and any Razorpay environment variables listed below under Project Settings → Environment Variables, then redeploy.
4. Vercel Blob storage is separate from Netlify Blobs; existing Netlify data is not copied automatically.

**Option B: Netlify**
1. Push this folder to a GitHub repo.
2. Netlify → *Add new site → Import an existing project* → pick the repo. Settings are read from `netlify.toml`.
3. Add the environment variables below, then redeploy.

**Option C: Netlify CLI**
```bash
npx netlify login
npx netlify init        # first time
npx netlify deploy --prod
```

### Environment variables (Netlify → Site configuration → Environment variables)
| Name | Purpose |
|---|---|
| `ADMIN_PASSWORD` | Password for /admin.html |
| `TOKEN_SECRET` | Long random string used to sign admin sessions (12 h) |
| `RAZORPAY_KEY_ID` | Razorpay key id (`rzp_test_…` for testing, `rzp_live_…` for real money) |
| `RAZORPAY_KEY_SECRET` | Razorpay key secret (server only, never in frontend) |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay Dashboard webhook signing secret (recommended for automatic payment capture) |

## First steps checklist
1. Open `/admin.html` and log in.
2. **Settings:** check WhatsApp (with country code), Instagram URL, email, UPI ID, delivery charge and free-delivery limit. Defaults are WhatsApp `91903565708` and UPI `7975370066@ybl`. Instagram and email are placeholders, so replace them.
3. **Products:** add your real products with up to 3 photos, colours, materials and dimensions, then delete the 3 sample products.
4. Place a ₹1 test order (make a ₹1 product, buy it, then delete it).
5. Switch Razorpay from test keys to live keys once the test passes.

## How it works
- Prices, stock and delivery are always recalculated on the server. The browser never sets a price.
- With Razorpay keys: order saved as Pending → Razorpay order created → customer pays → `/api/verify` checks the HMAC-SHA256 signature → order marked Paid and stock reduced (once).
- Without keys: order stays Pending. Customer sees a UPI link and a WhatsApp confirmation button. You mark it Paid in Admin.
- Checkout looks up Indian PIN codes for post-office/locality choices and fills district and state; customers can enter the location manually if lookup is unavailable.
- Delivery is free when the subtotal is **equal to or above** the free-delivery limit.

### Razorpay webhook
In the Razorpay Dashboard, add `https://<your-site>/api/razorpay-webhook`, copy the signing secret into `RAZORPAY_WEBHOOK_SECRET`, and subscribe to `payment.captured` and `order.paid`. The endpoint verifies the raw request body signature and is idempotent.

## Known limits
- Products live in one Blob and orders are one Blob each. Two admins saving at the very same moment can overwrite each other (last write wins). Fine for a small shop.
- Stock is reduced when an order is **Paid**, not when it is placed, so two people can order the last item at once. The second payment still goes through, so check stock before shipping.
- Paid stock is reduced exactly once; Cancelled/Refunded orders restore stock exactly once.
- Configure the Razorpay webhook so customers who close the page before verification are marked Paid automatically.
- Product photos are stored in Blobs (700 px JPEG, under ~450 KB each).
- No emails are sent. Customers get a confirmation panel and can track orders by order number + phone.
- The admin login has a 1-second delay on wrong passwords but no lockout.
