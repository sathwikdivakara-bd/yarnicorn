import net from "node:net";
import tls from "node:tls";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");

export function isSmtpConfigured() {
  return !!(process.env.SMTP_HOST && (process.env.EMAIL_FROM || process.env.SMTP_USER));
}

export function isEmailConfigured() {
  return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM) || isSmtpConfigured();
}

export function renderOtpEmail({ otp, purpose = "login", total, expiresMinutes = 5 }) {
  const isOrder = purpose === "order";
  const heading = isOrder
    ? "Confirm your YARNICORN order"
    : "Sign in to YARNICORN";
  const intro = isOrder
    ? `Use the 6-digit verification code below to confirm your order${Number.isFinite(Number(total)) ? ` of <strong>${inr(total)}</strong>` : ""}.`
    : "Use the 6-digit verification code below to sign in to your YARNICORN account.";
  return {
    subject: isOrder ? "Your YARNICORN Order Confirmation Code" : "Your YARNICORN Login Verification Code",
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
    <h2 style="margin:0 0 12px;font-size:20px;color:#50333E;">${heading}</h2>
    <p style="margin:0 0 20px;line-height:1.6;color:#50333E;font-size:15px;">
      ${intro}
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
    text: `YARNICORN ${isOrder ? "Order Confirmation" : "Login"} Code: ${otp}${isOrder && Number.isFinite(Number(total)) ? `\nOrder Total: ${inr(total)}` : ""}\n\nThis code expires in ${expiresMinutes} minutes and can only be used once.`,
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

export function renderOrderCancelledEmail({ order, appUrl = "" }) {
  const methodLabel = order.paymentMethod === "cod"
    ? "Cash on Delivery"
    : order.paymentMethod === "upi_on_delivery"
      ? "UPI on Delivery"
      : order.paymentMethod === "upi_scanner"
        ? "UPI QR Scanner"
        : order.paymentMethod === "razorpay"
          ? "Online Payment (Razorpay)"
          : "UPI";
  const itemsText = (order.items || []).map((i) => `${i.name} × ${i.qty}`).join(", ");
  const wasPaid = order.paymentStatus === "Paid" || order.paymentStatus === "Refunded";
  const contactUrl = appUrl ? `${appUrl.replace(/\/+$/, "")}/#contact` : "";

  return {
    subject: `Order Cancelled: ${order.orderNo} · YARNICORN`,
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#F7DCE3;font-family:'Nunito',Arial,sans-serif;color:#50333E;">
  <div style="max-width:580px;margin:0 auto;background:#FFF8F5;border:2px dashed #EAB7C5;border-radius:22px;padding:32px;">
    <div style="text-align:center;margin-bottom:20px;">
      <span style="font-size:30px;">🧶</span>
      <h1 style="margin:6px 0 4px;font-family:Georgia,serif;color:#A64D69;font-size:26px;">Order Cancelled</h1>
      <p style="margin:0;color:#7a5663;font-size:14px;">Hi ${esc(order.customer?.name || "there")}, your YARNICORN order <strong>${esc(order.orderNo)}</strong> has been cancelled.</p>
    </div>
    <div style="background:#fde7ec;border:1px dashed #EAB7C5;border-radius:16px;padding:14px 18px;margin-bottom:18px;font-size:14px;">
      <div><strong>Order No:</strong> ${esc(order.orderNo)}</div>
      <div><strong>Order Status:</strong> Cancelled</div>
      <div><strong>Payment:</strong> ${esc(methodLabel)} (${esc(order.paymentStatus)})</div>
      <div><strong>Items:</strong> ${esc(itemsText)}</div>
      <div><strong>Order Total:</strong> ${inr(order.total)}</div>
    </div>
    ${wasPaid ? `<p style="font-size:14px;line-height:1.6;color:#50333E;">If your payment has already been debited, any applicable refund will be processed within <strong>5–7 business days</strong>.</p>` : ""}
    <p style="font-size:13px;color:#7a5663;line-height:1.6;">If you have any questions or would like to place a new order, reply to this email or reach us on WhatsApp.</p>
    ${contactUrl ? `<p style="text-align:center;margin-top:20px;"><a href="${esc(contactUrl)}" style="display:inline-block;background:#A64D69;color:#FFF8F5;text-decoration:none;padding:10px 22px;border-radius:999px;font-weight:700;">Contact YARNICORN</a></p>` : ""}
  </div>
</body>
</html>`,
    text: `Hi ${order.customer?.name || "there"}, your YARNICORN order ${order.orderNo} has been cancelled.\nItems: ${itemsText}\nTotal: ${inr(order.total)}\nPayment: ${methodLabel} (${order.paymentStatus})${wasPaid ? "\nAny applicable refund will be processed within 5-7 business days." : ""}`,
  };
}

export function renderOrderStatusEmail({ order, status, appUrl = "" }) {
  const isOut = status === "Out for Delivery";
  const heading = isOut ? "Your Order is Out for Delivery!" : "Your Order Has Been Shipped!";
  const intro = isOut
    ? `Great news, ${esc(order.customer?.name || "there")}! Your YARNICORN order <strong>${esc(order.orderNo)}</strong> is out for delivery today.`
    : `Great news, ${esc(order.customer?.name || "there")}! Your handmade YARNICORN order <strong>${esc(order.orderNo)}</strong> has been shipped.`;
  const itemsText = (order.items || []).map((i) => `${i.name} × ${i.qty}`).join(", ");
  const trackUrl = appUrl ? `${appUrl.replace(/\/+$/, "")}/#track` : "";

  return {
    subject: `${isOut ? "Out for Delivery" : "Order Shipped"}: ${order.orderNo} · YARNICORN`,
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#F7DCE3;font-family:'Nunito',Arial,sans-serif;color:#50333E;">
  <div style="max-width:580px;margin:0 auto;background:#FFF8F5;border:2px dashed #EAB7C5;border-radius:22px;padding:32px;">
    <div style="text-align:center;margin-bottom:20px;">
      <span style="font-size:30px;">${isOut ? "🚚" : "📦"}</span>
      <h1 style="margin:6px 0 4px;font-family:Georgia,serif;color:#A64D69;font-size:25px;">${heading}</h1>
      <p style="margin:0;color:#7a5663;font-size:14px;">${intro}</p>
    </div>
    ${order.deliveryCode ? `<div style="text-align:center;background:#F7DCE3;border:2px dashed #A64D69;border-radius:16px;padding:16px;margin-bottom:18px;">
      <div style="font-size:12px;font-weight:800;color:#7a5663;letter-spacing:1px;">6-DIGIT DELIVERY VERIFICATION CODE</div>
      <div style="font-size:30px;font-weight:800;letter-spacing:6px;color:#A64D69;margin:6px 0;">${esc(order.deliveryCode)}</div>
      <div style="font-size:12px;color:#50333E;">Share this code with the delivery person to verify your parcel.</div>
    </div>` : ""}
    <div style="background:#FFF8F5;border:1px dashed #EAB7C5;border-radius:16px;padding:14px 18px;margin-bottom:18px;font-size:14px;">
      <div><strong>Order No:</strong> ${esc(order.orderNo)}</div>
      <div><strong>Status:</strong> ${esc(status)}</div>
      ${order.trackingId ? `<div><strong>India Post Tracking ID:</strong> ${esc(order.trackingId)}</div>` : ""}
      <div><strong>Items:</strong> ${esc(itemsText)}</div>
      <div><strong>Total:</strong> ${inr(order.total)}</div>
    </div>
    ${trackUrl ? `<p style="text-align:center;margin-top:20px;"><a href="${esc(trackUrl)}" style="display:inline-block;background:#A64D69;color:#FFF8F5;text-decoration:none;padding:10px 22px;border-radius:999px;font-weight:700;">Track Your Order</a></p>` : ""}
  </div>
</body>
</html>`,
    text: `${heading}\nOrder: ${order.orderNo}\nStatus: ${status}${order.deliveryCode ? `\n6-Digit Delivery Code: ${order.deliveryCode}` : ""}${order.trackingId ? `\nIndia Post Tracking ID: ${order.trackingId}` : ""}\nItems: ${itemsText}\nTotal: ${inr(order.total)}`,
  };
}

async function sendViaSmtp({ from, to, subject, html, text }) {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER || "";
  const pass = process.env.SMTP_PASS || "";
  const useImplicitTls = port === 465;

  const extractAddr = (addr) => {
    const m = String(addr || "").match(/<([^>]+)>/);
    return m ? m[1] : String(addr || "").trim();
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      reject(err);
    };

    let socket = useImplicitTls
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });

    let buffer = "";
    const readResponse = () => new Promise((res, rej) => {
      const check = () => {
        const lines = buffer.split(/\r?\n/);
        for (let i = 0; i < lines.length - 1; i++) {
          if (/^\d{3} /.test(lines[i])) {
            const code = Number(lines[i].slice(0, 3));
            const msg = lines.slice(0, i + 1).join("\n");
            buffer = lines.slice(i + 1).join("\n");
            res({ code, msg });
            return true;
          }
        }
        return false;
      };
      if (check()) return;
      const onData = (chunk) => {
        buffer += chunk.toString("utf8");
        if (check()) {
          socket.off("data", onData);
          socket.off("error", onErr);
        }
      };
      const onErr = (err) => {
        socket.off("data", onData);
        rej(err);
      };
      socket.on("data", onData);
      socket.once("error", onErr);
    });

    const cmd = async (line, expectedCodes) => {
      socket.write(line + "\r\n");
      const r = await readResponse();
      if (!expectedCodes.includes(r.code)) {
        const err = new Error(`SMTP error (${r.code}): ${r.msg}`);
        err.status = 502;
        throw err;
      }
      return r;
    };

    socket.once("error", fail);
    (async () => {
      const greet = await readResponse();
      if (greet.code !== 220) throw new Error(`SMTP greeting failed (${greet.code})`);
      const ehlo = await cmd("EHLO yarnicorn.local", [250]);
      if (!useImplicitTls && /STARTTLS/i.test(ehlo.msg)) {
        await cmd("STARTTLS", [220]);
        socket = await new Promise((res, rej) => {
          const tlsSock = tls.connect({ socket, servername: host }, () => res(tlsSock));
          tlsSock.once("error", rej);
        });
        buffer = "";
        await cmd("EHLO yarnicorn.local", [250]);
      }
      if (user && pass) {
        await cmd("AUTH LOGIN", [334]);
        await cmd(Buffer.from(user, "utf8").toString("base64"), [334]);
        await cmd(Buffer.from(pass, "utf8").toString("base64"), [235]);
      }
      await cmd(`MAIL FROM:<${extractAddr(from)}>`, [250]);
      await cmd(`RCPT TO:<${extractAddr(to)}>`, [250, 251]);
      await cmd("DATA", [354]);
      const boundary = `yc_${Date.now().toString(36)}`;
      const safeBody = (str) => String(str || "").replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
      const rawMsg = [
        `From: ${from}`,
        `To: ${to}`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@yarnicorn.local>`,
        "MIME-Version: 1.0",
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        safeBody(text),
        `--${boundary}`,
        "Content-Type: text/html; charset=utf-8",
        "",
        safeBody(html),
        `--${boundary}--`,
        ".",
      ].join("\r\n");
      await cmd(rawMsg, [250]);
      await cmd("QUIT", [221]);
      if (!settled) {
        settled = true;
        socket.end();
        resolve({ ok: true, provider: "smtp" });
      }
    })().catch(fail);
  });
}

export async function sendTransactionalEmail({ to, subject, html, text }) {
  const apiKey = process.env.RESEND_API_KEY || "";
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || "YARNICORN <no-reply@yarnicorn.local>";

  if (isSmtpConfigured()) {
    return sendViaSmtp({ from, to, subject, html, text });
  }

  if (apiKey && process.env.EMAIL_FROM) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html, text }),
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

  if (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV === "production") {
    const err = new Error("Email service is not configured. Set RESEND_API_KEY and EMAIL_FROM (or SMTP_* variables) in environment variables.");
    err.status = 503;
    throw err;
  }

  console.log(`[YARNICORN DEV EMAIL] To: ${to} | Subject: ${subject}\n${text || ""}`);
  return { ok: true, provider: "console-dev" };
}
