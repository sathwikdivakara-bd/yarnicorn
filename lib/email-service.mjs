const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");

export function isEmailConfigured() {
  return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export function renderOtpEmail({ otp, expiresMinutes = 5 }) {
  return {
    subject: "Your YARNICORN Verification Code",
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#F7DCE3;font-family:'Nunito',Arial,sans-serif;color:#50333E;">
  <div style="max-width:520px;margin:0 auto;background:#FFF8F5;border:2px dashed #EAB7C5;border-radius:22px;padding:32px;box-shadow:0 8px 24px rgba(80,51,62,0.1);">
    <div style="text-align:center;margin-bottom:20px;">
      <span style="font-size:28px;">✿</span>
      <h1 style="margin:8px 0 4px;font-family:Georgia,serif;color:#A64D69;font-size:26px;letter-spacing:1.5px;">YARNICORN</h1>
      <p style="margin:0;color:#7a5663;font-size:13px;">Handmade with Love, Stitched for You</p>
    </div>
    <h2 style="margin:0 0 12px;font-size:20px;color:#50333E;">Verify your email to complete your order</h2>
    <p style="margin:0 0 20px;line-height:1.6;color:#50333E;font-size:15px;">
      Use the 6-digit verification code below to confirm your email address at checkout.
    </p>
    <div style="text-align:center;background:#F7DCE3;border:2px dashed #EAB7C5;border-radius:16px;padding:18px;margin:20px 0;">
      <span style="font-size:34px;font-weight:800;letter-spacing:8px;color:#A64D69;">${esc(otp)}</span>
    </div>
    <p style="margin:0 0 8px;font-size:13px;color:#7a5663;">
      This code expires in <strong>${expiresMinutes} minutes</strong> and can only be used once.
    </p>
    <p style="margin:0;font-size:13px;color:#7a5663;">
      If you did not request this code, you can safely ignore this email.
    </p>
  </div>
</body>
</html>`,
    text: `YARNICORN Verification Code: ${otp}\n\nThis code expires in ${expiresMinutes} minutes and can only be used once.`,
  };
}

export function renderOrderConfirmationEmail({ order, appUrl = "" }) {
  const destination = [order.customer?.address, order.customer?.locality, order.customer?.district, order.customer?.state]
    .filter(Boolean).join(", ");
  const methodLabel = order.paymentMethod === "cod"
    ? "Cash on Delivery"
    : order.paymentMethod === "upi_on_delivery"
      ? "UPI on Delivery"
      : order.paymentMethod === "upi_scanner"
        ? "UPI QR Scanner"
        : order.paymentMethod === "razorpay"
          ? "Online Payment (Razorpay)"
          : "UPI";
  const itemsHtml = (order.items || []).map((item) => {
    const opts = Object.entries(item.options || {}).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(" · ");
    return `<tr>
      <td style="padding:10px 8px;border-bottom:1px dashed #EAB7C5;">
        <strong>${esc(item.name)}</strong>${opts ? `<br><small style="color:#7a5663;">${opts}</small>` : ""}${item.note ? `<br><small style="color:#7a5663;">Note: ${esc(item.note)}</small>` : ""}
      </td>
      <td style="padding:10px 8px;border-bottom:1px dashed #EAB7C5;text-align:center;">${item.qty}</td>
      <td style="padding:10px 8px;border-bottom:1px dashed #EAB7C5;text-align:right;">${inr(item.price * item.qty)}</td>
    </tr>`;
  }).join("");

  const trackUrl = appUrl ? `${appUrl.replace(/\/+$/, "")}/#contact` : "";

  return {
    subject: `Order Confirmed: ${order.orderNo} · YARNICORN`,
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#F7DCE3;font-family:'Nunito',Arial,sans-serif;color:#50333E;">
  <div style="max-width:580px;margin:0 auto;background:#FFF8F5;border:2px dashed #EAB7C5;border-radius:22px;padding:32px;">
    <div style="text-align:center;margin-bottom:20px;">
      <span style="font-size:30px;">🧶</span>
      <h1 style="margin:6px 0 4px;font-family:Georgia,serif;color:#A64D69;font-size:26px;">Thank you, ${esc(order.customer?.name)}!</h1>
      <p style="margin:0;color:#7a5663;font-size:14px;">Your handmade YARNICORN order <strong>${esc(order.orderNo)}</strong> is confirmed.</p>
    </div>
    <div style="background:#F7DCE3;border-radius:16px;padding:14px 18px;margin-bottom:20px;font-size:14px;">
      <div><strong>Order Status:</strong> ${esc(order.orderStatus)}</div>
      <div><strong>Payment Method:</strong> ${esc(methodLabel)} (${esc(order.paymentStatus)})</div>
      ${order.deliveryCode ? `<div><strong>6-Digit Delivery Code:</strong> <span style="font-size:16px;font-weight:800;letter-spacing:2px;color:#A64D69;">${esc(order.deliveryCode)}</span></div>` : ""}
      ${order.trackingId ? `<div><strong>India Post Tracking ID:</strong> ${esc(order.trackingId)}</div>` : ""}
      <div><strong>Estimated Delivery:</strong> ${esc(order.estimatedDelivery || "Made to order in 3–7 days · Delivery in 4–8 days")}</div>
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:16px;">
      <thead>
        <tr style="background:#FFF8F5;color:#A64D69;">
          <th style="padding:8px;text-align:left;">Item</th>
          <th style="padding:8px;text-align:center;">Qty</th>
          <th style="padding:8px;text-align:right;">Total</th>
        </tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>
    <div style="text-align:right;font-size:14px;margin-bottom:20px;">
      <div>Subtotal: ${inr(order.subtotal)}</div>
      <div>Delivery: ${order.delivery ? inr(order.delivery) : "Free"}</div>
      <div style="font-size:18px;font-weight:800;color:#A64D69;margin-top:6px;">Total: ${inr(order.total)}</div>
    </div>
    <div style="background:#FFF8F5;border:1px dashed #EAB7C5;border-radius:14px;padding:14px;font-size:13px;">
      <strong>Delivery Address</strong><br>
      ${esc(order.customer?.name)} · ${esc(order.customer?.phone)}<br>
      ${esc(destination)} - ${esc(order.customer?.pin)}
    </div>
    ${trackUrl ? `<p style="text-align:center;margin-top:20px;"><a href="${esc(trackUrl)}" style="display:inline-block;background:#A64D69;color:#FFF8F5;text-decoration:none;padding:10px 22px;border-radius:999px;font-weight:700;">Track Your Order</a></p>` : ""}
  </div>
</body>
</html>`,
    text: `Thank you ${order.customer?.name}! Your YARNICORN order ${order.orderNo} is confirmed.\nTotal: ${inr(order.total)}\nPayment: ${methodLabel} (${order.paymentStatus})\nStatus: ${order.orderStatus}`,
  };
}

export async function sendTransactionalEmail({ to, subject, html, text }) {
  const apiKey = process.env.RESEND_API_KEY || "";
  const from = process.env.EMAIL_FROM || "";
  if (!apiKey || !from) {
    const err = new Error("Email service is not configured. Set RESEND_API_KEY and EMAIL_FROM in environment variables.");
    err.status = 503;
    throw err;
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ from, to: [to], subject, html, text }),
  });
  if (!response.ok) {
    let detail = "";
    try {
      const data = await response.json();
      detail = data?.message || data?.error || "";
    } catch { /* ignore */ }
    const err = new Error(detail ? `Could not send email: ${detail}` : "Could not send email. Please try again.");
    err.status = 502;
    throw err;
  }
  return response.json();
}
