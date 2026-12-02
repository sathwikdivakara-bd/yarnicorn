# YARNICORN handmade crochet shop

YARNICORN is a handmade-crochet storefront built with plain HTML, CSS and vanilla JavaScript. The customer shop and Admin dashboard share one API handler. Vercel serves the static site and API; product, order, settings, rate-limit and photo records use a private Vercel Blob store.

## Project layout

```text
api/index.js                # Vercel Function entry point
lib/vercel-blob-store.mjs   # private Vercel Blob storage adapter
vercel.json                 # /api/* rewrite, static output and headers
netlify/functions/api.mjs   # shared API logic and optional Netlify adapter
public/index.html
public/styles.css
public/app.js
public/admin.html
public/admin.js
```

## Run locally

```bash
npm install
npx vercel login
npx vercel link
```

Create and connect a **private** Vercel Blob store in the Vercel project’s **Storage** tab. Connect it to Development, Preview and Production. Then pull the development environment and run the Vercel runtime:

```bash
npx vercel env pull .env.local
npx vercel dev
```

The local site is available at `http://localhost:3000`. Add these server-only variables in Vercel Project Settings → Environment Variables:

```dotenv
ADMIN_PASSWORD=replace-with-a-strong-password
TOKEN_SECRET=replace-with-a-long-random-secret
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
```

Vercel Blob’s project connection provides the storage credentials to the Function. Keep Razorpay values empty to use the UPI and WhatsApp fallback. Never put secrets in `public/`; `.env.local` is ignored by Git.

## Deploy

Deploy through the linked GitHub repository or the Vercel CLI:

```bash
npx vercel --prod
```

Set these variables in Vercel and redeploy:

| Variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD` | Password for `/admin.html` |
| `TOKEN_SECRET` | Secret used to sign 12-hour Admin tokens |
| `RAZORPAY_KEY_ID` | Razorpay test or live key ID |
| `RAZORPAY_KEY_SECRET` | Razorpay server-side key secret |
| `RAZORPAY_WEBHOOK_SECRET` | Webhook signing secret; required for webhook verification |
| Vercel Blob connection | Private persistent storage for API data |

> **Existing data:** Vercel Blob is a separate store from Netlify Blobs. Existing Netlify products, orders, settings and photos are not copied automatically. The new Vercel store seeds three sample products if empty; do not switch a live shop until you have migrated the records you need.

### Configure the Razorpay webhook

In the Razorpay Dashboard, add this webhook URL:

```text
https://<your-site>/api/razorpay-webhook
```

Set the same webhook secret in `RAZORPAY_WEBHOOK_SECRET` and subscribe to `payment.captured` and `order.paid`. The webhook verifies the signature against the raw request body and safely ignores unknown event types.

## First steps

1. Open `/admin.html` and log in with `ADMIN_PASSWORD`.
2. In **Settings**, confirm WhatsApp (`919035656708`), UPI (`7975370066@ybl`), delivery charge, free-delivery threshold and contact links.
3. Add your real products and photos in **Products**. The store starts with three sample products only when its product store is empty.
4. Place a ₹1 test order and confirm it appears in Admin and can be tracked.
5. Configure Razorpay test keys and verify a test payment before switching to live keys.

The five default, editable categories are Bags, Keychains, Flowers, Scarves and Spider-Man Collection. Review applicable licensing rules before selling licensed character merchandise.

## How it works

- Shop and Admin always use the same live API. Products and categories refresh from the API; customer-device `localStorage` is limited to cart and wishlist.
- Product prices, option extras, stock, delivery and totals are recalculated by the server.
- Razorpay payments are verified server-side. The signed webhook also marks captured orders Paid if the customer closes the checkout before the browser verification call completes.
- Paid orders reduce stock once; cancelling or refunding a reduced order restores stock once. If paid stock is no longer available, the order remains Paid and Admin shows a **Check stock** warning.
- Without Razorpay keys, customers receive UPI and WhatsApp confirmation options; an Admin can mark the order Paid.
- Customers can track an order with its order number and phone number.
- Product photos are resized to JPEG at up to 700 px and uploaded individually (maximum six photos per product).

## Known limits

- Product stock is adjusted when an order becomes Paid, not when it is first placed. Multiple pending customers can therefore attempt to pay for the last item; a late payment is still recorded and flagged for Admin review if stock is short.
- Vercel Blob conditional writes protect concurrent product updates. Blob storage does not provide a multi-record transaction, so order-status and stock changes cannot be made atomically together. Keep the shop's write volume modest and monitor stock.
- Admin rate limits and tracking limits are stored in Blobs; they are basic abuse controls, not a substitute for a dedicated identity provider or distributed rate-limiting service.
- There are no customer accounts or paid email notifications. Customers receive on-page order confirmation and can use order tracking.
