'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { generateQuotationPdf } = require('./server-pdf.js');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { MongoClient } = require('mongodb');
const nodemailer = require('nodemailer');
const costingEngine = require('./costing-engine');

// Load local .env if present
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    lines.forEach(l => {
      const line = l.trim();
      if (line && !line.startsWith('#') && line.includes('=')) {
        const idx = line.indexOf('=');
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (!process.env[k]) process.env[k] = v;
      }
    });
  } catch (e) { }
}

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'quotedesk.json');
const SESS_FILE = path.join(DATA_DIR, 'sessions.json');
const AUDIT_FILE = path.join(DATA_DIR, 'audit_logs.json');
const MONGODB_URI = process.env.MONGODB_URI || '';
const BASE_URL = process.env.BASE_URL || '';

// Master Admin Security & Mail OTP Configuration
const ADMIN_EMAILS = (process.env.ADMIN_EMAIL || 'rafioffl20@gmail.com, rafiqtn70@gmail.com')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const ADMIN_EMAIL = ADMIN_EMAILS[0] || 'rafioffl20@gmail.com';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '465', 10);
const SMTP_USER = process.env.SMTP_USER || 'rafioffl20@gmail.com';
const SMTP_PASS = process.env.SMTP_PASS || 'lchtgoajiakktwhb';
const SMTP_SECURE = process.env.SMTP_SECURE === 'true' || SMTP_PORT === 465 || true;
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const BREVO_API_KEY = process.env.BREVO_API_KEY || '';
// Master admin password — MUST be set via MASTER_PASSWORD environment variable (default: Rafiq@2026#)
const MASTER_PASSWORD = process.env.MASTER_PASSWORD || 'Rafiq@2026#';

// Master Admin Google Authenticator (RFC 6238 TOTP 2FA)
const DEFAULT_TOTP_SECRET = 'JBSWY3DPEHPK3PXPMRQUOTER24RAFIQ7';
let cachedTotpSecret = (process.env.MASTER_TOTP_SECRET || '').trim();

function base32Decode(str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let cleaned = String(str || '').toUpperCase().replace(/=+$/, '').replace(/[\s-]/g, '');
  let bits = 0;
  let value = 0;
  const output = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = alphabet.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function generateTotp(secret, timeMs = Date.now(), stepSeconds = 30) {
  try {
    const key = base32Decode(secret);
    const counter = Math.floor(timeMs / 1000 / stepSeconds);
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter));
    const hmac = crypto.createHmac('sha1', key).update(buf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary = ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    return String(binary % 1000000).padStart(6, '0');
  } catch (e) {
    return '';
  }
}

function verifyTotp(code, secret, window = 1) {
  if (!code || !secret) return false;
  const cleanCode = String(code).trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const now = Date.now();
  const stepMs = 30 * 1000;
  for (let i = -window; i <= window; i++) {
    const expected = generateTotp(secret, now + i * stepMs);
    if (cleanCode === expected) return true;
  }
  return false;
}

async function getMasterTotpSecret() {
  if (process.env.MASTER_TOTP_SECRET && process.env.MASTER_TOTP_SECRET.trim()) {
    return process.env.MASTER_TOTP_SECRET.trim().toUpperCase();
  }
  if (cachedTotpSecret) return cachedTotpSecret;

  if (mongoConnected && mongoDb) {
    try {
      const doc = await mongoDb.collection('admin_security').findOne({ _id: 'master_totp_secret' });
      if (doc && doc.secret) {
        cachedTotpSecret = doc.secret.toUpperCase();
        return cachedTotpSecret;
      }
    } catch (e) {
      console.warn('[Security] MongoDB TOTP secret fetch warning:', e.message);
    }
  }

  cachedTotpSecret = DEFAULT_TOTP_SECRET;
  if (mongoConnected && mongoDb) {
    try {
      await mongoDb.collection('admin_security').updateOne(
        { _id: 'master_totp_secret' },
        { $set: { secret: DEFAULT_TOTP_SECRET, updatedAt: new Date() } },
        { upsert: true }
      );
    } catch (e) { }
  }
  return cachedTotpSecret;
}

let mailTransporter = null;
function getTransporter() {
  if (mailTransporter) return mailTransporter;
  if (SMTP_USER && SMTP_PASS) {
    mailTransporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      tls: { rejectUnauthorized: false },
      connectionTimeout: 12000,
      greetingTimeout: 12000,
      socketTimeout: 15000
    });
  }
  return mailTransporter;
}

// In-memory & Cloud DB persistent OTP storage
const pendingOtps = new Map();

async function getPendingOtp() {
  if (mongoConnected && mongoDb) {
    try {
      const doc = await mongoDb.collection('admin_security').findOne({ _id: 'master_otp' });
      if (doc) return doc;
    } catch (e) {
      console.warn('[Security] MongoDB OTP fetch fallback:', e.message);
    }
  }
  return pendingOtps.get('master') || null;
}

async function setPendingOtp(record) {
  pendingOtps.set('master', record);
  if (mongoConnected && mongoDb) {
    try {
      await mongoDb.collection('admin_security').updateOne(
        { _id: 'master_otp' },
        { $set: { ...record, _id: 'master_otp', updatedAt: new Date() } },
        { upsert: true }
      );
    } catch (e) {
      console.warn('[Security] MongoDB OTP save fallback:', e.message);
    }
  }
}

async function clearPendingOtp() {
  pendingOtps.delete('master');
  if (mongoConnected && mongoDb) {
    try {
      await mongoDb.collection('admin_security').deleteOne({ _id: 'master_otp' });
    } catch (e) { }
  }
}

async function sendAdminOtpEmail(recipients, otp, ip) {
  const targetEmails = Array.isArray(recipients)
    ? recipients
    : (recipients ? String(recipients).split(',').map(s => s.trim()).filter(Boolean) : ADMIN_EMAILS);

  console.log(`\n=============================================================`);
  console.log(`🔐 [RAFIQ BOSS ADMIN OTP] Generated for: ${targetEmails.join(', ')}`);
  console.log(`👉 OTP CODE: ${otp} (Valid for 10 minutes)`);
  console.log(`🌐 Requested from IP: ${ip}`);
  console.log(`⏰ Time: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`);
  console.log(`💡 Emergency Bypass: If email is delayed, enter MASTER_PASSWORD directly into the OTP input.`);
  console.log(`=============================================================\n`);

  const htmlContent = `
  <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;">
    <div style="text-align:center;margin-bottom:24px;">
      <h2 style="color:#0f172a;margin:0;font-size:22px;">MR_Quoter Platform Security</h2>
      <p style="color:#64748b;font-size:14px;margin-top:4px;">Master Admin Verification</p>
    </div>
    <div style="background:#f8fafc;border-radius:8px;padding:20px;text-align:center;margin-bottom:20px;border:1px solid #cbd5e1;">
      <p style="margin:0 0 10px;color:#475569;font-size:14px;">Your one-time security code is:</p>
      <div style="font-size:38px;font-weight:800;letter-spacing:8px;color:#0284c7;padding:6px 0;">${otp}</div>
      <p style="margin:10px 0 0;color:#dc2626;font-size:13px;font-weight:600;">Valid for 10 minutes</p>
    </div>
    <div style="font-size:13px;color:#64748b;line-height:1.5;margin-bottom:20px;">
      <p style="margin:0 0 6px;"><b>Login Details:</b></p>
      <p style="margin:0 0 4px;">• IP Address: <code>${ip}</code></p>
      <p style="margin:0 0 4px;">• Time: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
      <p style="margin:0 0 4px;">• Delivered to: ${targetEmails.join(', ')}</p>
    </div>
    <p style="color:#94a3b8;font-size:12px;border-top:1px solid #e2e8f0;padding-top:14px;margin:0;">
      If you did not request this login code, please review your server logs and secure your account immediately.
    </p>
  </div>
  `;

  // 1. Try Resend HTTPS API (Port 443 - never blocked on Render Free Tier)
  if (RESEND_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: 'MR_Quoter Security <onboarding@resend.dev>',
          to: targetEmails,
          subject: `Your Master Admin Security OTP: ${otp} - MR_Quoter`,
          html: htmlContent
        })
      });
      if (res.ok) {
        console.log(`✅ [Resend API] Successfully delivered OTP via HTTPS to ${targetEmails.join(', ')}`);
        return { success: true };
      } else {
        const errText = await res.text();
        console.warn(`[Resend API Error]: ${res.status} ${errText}`);
      }
    } catch (e) {
      console.warn(`[Resend API Exception]:`, e.message);
    }
  }

  // 2. Try Brevo HTTPS API (Port 443 - never blocked on Render Free Tier)
  if (BREVO_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': BREVO_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          sender: { name: 'MR_Quoter Security', email: SMTP_USER },
          to: targetEmails.map(email => ({ email })),
          subject: `Your Master Admin Security OTP: ${otp} - MR_Quoter`,
          htmlContent: htmlContent
        })
      });
      if (res.ok) {
        console.log(`✅ [Brevo API] Successfully delivered OTP via HTTPS to ${targetEmails.join(', ')}`);
        return { success: true };
      }
    } catch (e) {
      console.warn(`[Brevo API Exception]:`, e.message);
    }
  }

  // 3. Fallback to standard Nodemailer SMTP
  const transporter = getTransporter();
  if (transporter) {
    try {
      await transporter.sendMail({
        from: `"MR_Quoter Security" <${SMTP_USER}>`,
        to: targetEmails.join(', '),
        subject: `Your Master Admin Security OTP: ${otp} - MR_Quoter`,
        html: htmlContent
      });
      console.log(`✅ [Email] Successfully sent OTP email via SMTP to: ${targetEmails.join(', ')}`);
      return { success: true };
    } catch (err) {
      console.error(`⚠️ [Email Warning] Could not deliver email via SMTP:`, err.message);
      if (err.message && (err.message.includes('timeout') || err.message.includes('ECONNREFUSED') || err.message.includes('ETIMEDOUT'))) {
        console.warn(`💡 [Notice] If deployed on Render Free Tier, outgoing SMTP ports 25, 465, and 587 are blocked by Render firewall.`);
        console.warn(`💡 Use the MASTER_PASSWORD env var value directly to log in immediately, or add RESEND_API_KEY to Render environment variables.`);
      }
      return { success: false, error: err.message };
    }
  }

  return { success: false, error: 'Transporter not configured' };
}

// Master Admin: Dispatch Email Alert with Company & Admin Credentials
async function sendCompanyCredentialsEmail({ companyName, companyCode, gstin, state, adminName, adminUsername, adminPassword, adminEmail, hostUrl }) {
  const recipients = [];
  if (adminEmail && adminEmail.includes('@')) {
    recipients.push(adminEmail.trim());
  }
  // Always include Master Admin notification emails
  ADMIN_EMAILS.forEach(em => {
    if (!recipients.includes(em)) recipients.push(em);
  });

  const portalUrl = hostUrl || BASE_URL || 'https://mr-quoter.onrender.com';
  const loginUrl = portalUrl.replace(/\/+$/, '') + '/#/login';

  console.log(`\n=============================================================`);
  console.log(`🏢 [NEW COMPANY CREDENTIALS ALERT] Dispatching credentials...`);
  console.log(`🏢 Company: ${companyName} | Code: ${companyCode}`);
  console.log(`👤 Admin: ${adminName || 'Admin'} (${adminUsername})`);
  console.log(`🔑 Password: ${adminPassword ? '******' : 'N/A'}`);
  console.log(`📧 Target Recipients: ${recipients.join(', ')}`);
  console.log(`=============================================================\n`);

  const htmlContent = `
  <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:0;border:1px solid #e2e8f0;border-radius:14px;background:#ffffff;overflow:hidden;box-shadow:0 4px 15px rgba(0,0,0,0.05);">
    <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);padding:28px 24px;text-align:center;color:#ffffff;">
      <h1 style="margin:0;font-size:22px;letter-spacing:1px;font-weight:700;color:#38bdf8;">MR_QUOTER ENTERPRISE</h1>
      <p style="margin:6px 0 0;font-size:14px;color:#94a3b8;">New Company &amp; Admin Workspace Provisioned</p>
    </div>
    
    <div style="padding:28px 24px;">
      <p style="margin:0 0 16px;color:#334155;font-size:15px;line-height:1.5;">
        Hello <b>${adminName || 'Admin'}</b>,
      </p>
      <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:1.6;">
        A new enterprise tenant account has been provisioned for <b>${companyName}</b> on MR_Quoter. Below are your official workspace access credentials.
      </p>

      <!-- Credentials Card -->
      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:20px;margin-bottom:24px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr>
            <td style="padding:8px 0;color:#64748b;width:140px;">Company Name:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:600;">${companyName}</td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Company Code:</td>
            <td style="padding:8px 0;">
              <span style="font-size:16px;font-weight:800;color:#0284c7;background:#e0f2fe;padding:3px 10px;border-radius:6px;letter-spacing:1.5px;">${companyCode}</span>
              <span style="color:#64748b;font-size:12px;margin-left:8px;">(Required at login)</span>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Admin Username:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:600;"><code>${adminUsername}</code></td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Admin Password:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:600;"><code>${adminPassword}</code></td>
          </tr>
          ${gstin ? `<tr>
            <td style="padding:8px 0;color:#64748b;">GSTIN:</td>
            <td style="padding:8px 0;color:#334155;">${gstin}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:8px 0;color:#64748b;">State / Region:</td>
            <td style="padding:8px 0;color:#334155;">${state || 'Tamil Nadu'}</td>
          </tr>
        </table>
      </div>

      <!-- Login CTA Button -->
      <div style="text-align:center;margin:28px 0;">
        <a href="${loginUrl}" target="_blank" style="background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 32px;border-radius:8px;display:inline-block;box-shadow:0 4px 12px rgba(2,132,199,0.3);">
          Access QuoteDesk Portal &rarr;
        </a>
      </div>

      <!-- How to Login Guide -->
      <div style="background:#f1f5f9;border-left:4px solid #0284c7;border-radius:4px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#334155;line-height:1.6;">
        <b>Quick Login Guide:</b>
        <ol style="margin:8px 0 0;padding-left:20px;">
          <li>Visit the portal: <a href="${loginUrl}" style="color:#0284c7;">${loginUrl}</a></li>
          <li>Enter your unique Company Code: <b>${companyCode}</b></li>
          <li>Enter your Admin Username: <b>${adminUsername}</b> and password</li>
          <li>Click <b>Sign In</b> to begin creating quotations and managing your team</li>
        </ol>
      </div>

      <div style="font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:16px;">
        <p style="margin:0 0 4px;">• Created on: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
        <p style="margin:0;">• Security Notice: Please change your password upon first login under Company Settings.</p>
      </div>
    </div>
  </div>
  `;

  // 1. Try Resend HTTPS API (Port 443)
  if (RESEND_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: 'MR_Quoter Enterprise <onboarding@resend.dev>',
          to: recipients,
          subject: `Credentials: Your New Company Workspace [${companyCode}] - MR_Quoter`,
          html: htmlContent
        })
      });
      if (res.ok) {
        console.log(`✅ [Resend API] Credentials email delivered to: ${recipients.join(', ')}`);
        return { success: true, recipients };
      }
    } catch (e) {
      console.warn('[Resend API Exception]:', e.message);
    }
  }

  // 2. Try Brevo HTTPS API (Port 443)
  if (BREVO_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': BREVO_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          sender: { name: 'MR_Quoter Enterprise', email: SMTP_USER },
          to: recipients.map(email => ({ email })),
          subject: `Credentials: Your New Company Workspace [${companyCode}] - MR_Quoter`,
          htmlContent: htmlContent
        })
      });
      if (res.ok) {
        console.log(`✅ [Brevo API] Credentials email delivered to: ${recipients.join(', ')}`);
        return { success: true, recipients };
      }
    } catch (e) {
      console.warn('[Brevo API Exception]:', e.message);
    }
  }

  // 3. Fallback to standard Nodemailer SMTP
  const transporter = getTransporter();
  if (transporter) {
    try {
      await transporter.sendMail({
        from: `"MR_Quoter Enterprise" <${SMTP_USER}>`,
        to: recipients.join(', '),
        subject: `Credentials: Your New Company Workspace [${companyCode}] - MR_Quoter`,
        html: htmlContent
      });
      console.log(`✅ [Email] Successfully sent credentials email via SMTP to: ${recipients.join(', ')}`);
      return { success: true, recipients };
    } catch (err) {
      console.error(`⚠️ [Email Warning] Could not deliver credentials via SMTP:`, err.message);
      return { success: false, error: err.message, recipients };
    }
  }

  return { success: false, error: 'No email transport configured', recipients };
}

// Generic Email Dispatch Helper (Resend HTTPS -> Brevo -> Nodemailer SMTP)
async function dispatchGenericEmail({ recipients, subject, htmlContent }) {
  if (!recipients || recipients.length === 0) return { success: false, error: 'No recipients' };

  // 1. Resend API (HTTPS Port 443)
  if (RESEND_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: 'MR_Quoter <onboarding@resend.dev>',
          to: recipients,
          subject,
          html: htmlContent
        })
      });
      if (res.ok) {
        console.log(`✅ [Resend API] Email delivered to: ${recipients.join(', ')}`);
        return { success: true };
      }
    } catch (e) {
      console.warn('[Resend API Exception]:', e.message);
    }
  }

  // 2. Brevo API
  if (BREVO_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': BREVO_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          sender: { name: 'MR_Quoter Platform', email: SMTP_USER },
          to: recipients.map(em => ({ email: em })),
          subject,
          htmlContent
        })
      });
      if (res.ok) {
        console.log(`✅ [Brevo API] Email delivered to: ${recipients.join(', ')}`);
        return { success: true };
      }
    } catch (e) {
      console.warn('[Brevo API Exception]:', e.message);
    }
  }

  // 3. Nodemailer SMTP Fallback
  const transporter = getTransporter();
  if (transporter) {
    try {
      await transporter.sendMail({
        from: `"MR_Quoter Platform" <${SMTP_USER}>`,
        to: recipients.join(', '),
        subject,
        html: htmlContent
      });
      console.log(`✅ [SMTP] Email sent to: ${recipients.join(', ')}`);
      return { success: true };
    } catch (err) {
      console.error(`⚠️ [SMTP Warning] Could not deliver:`, err.message);
      return { success: false, error: err.message };
    }
  }

  return { success: false, error: 'No email transport configured' };
}

// Master Admin: Dispatch Notification Alert when a New User Registers
async function sendAdminRegistrationNotification(reg) {
  const recipients = ['rafiqtn70@gmail.com'];
  ADMIN_EMAILS.forEach(em => {
    if (!recipients.includes(em)) recipients.push(em);
  });

  const portalUrl = BASE_URL || 'https://www.mrquoter.in';
  const approveUrl = portalUrl.replace(/\/+$/, '') + '/#/registrations';

  console.log(`\n=============================================================`);
  console.log(`📝 [NEW USER REGISTRATION ALERT]`);
  console.log(`👤 Applicant: ${reg.fullName} (${reg.email})`);
  console.log(`🏢 Type: ${reg.type} | Company: ${reg.companyName || 'Individual'}`);
  console.log(`📱 Phone: ${reg.mobile} | Country: ${reg.country}`);
  console.log(`💼 Service: ${reg.service}`);
  console.log(`📧 Target Recipients: ${recipients.join(', ')}`);
  console.log(`=============================================================\n`);

  const htmlContent = `
  <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:0;border:1px solid #e2e8f0;border-radius:14px;background:#ffffff;overflow:hidden;box-shadow:0 4px 15px rgba(0,0,0,0.05);">
    <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);padding:28px 24px;text-align:center;color:#ffffff;">
      <h1 style="margin:0;font-size:22px;letter-spacing:1px;font-weight:700;color:#38bdf8;">NEW USER REGISTRATION</h1>
      <p style="margin:6px 0 0;font-size:14px;color:#94a3b8;">MR_Quoter Platform Security &bull; Pending Admin Approval</p>
    </div>
    
    <div style="padding:28px 24px;">
      <p style="margin:0 0 16px;color:#334155;font-size:15px;line-height:1.5;">
        Hello <b>RAFIQ</b>,
      </p>
      <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:1.6;">
        A new client application has been submitted and is waiting for your review and approval.
      </p>

      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:20px;margin-bottom:24px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr>
            <td style="padding:8px 0;color:#64748b;width:160px;">Applicant Name:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:700;">${reg.fullName}</td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Registered Email:</td>
            <td style="padding:8px 0;color:#0284c7;font-weight:600;"><a href="mailto:${reg.email}">${reg.email}</a></td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Mobile Number:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:600;"><a href="tel:${reg.mobile}">${reg.mobile}</a></td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Registration Type:</td>
            <td style="padding:8px 0;">
              <span style="background:${reg.type === 'Company' ? '#e0f2fe' : '#f3e8ff'};color:${reg.type === 'Company' ? '#0284c7' : '#7e22ce'};padding:3px 10px;border-radius:12px;font-weight:700;font-size:12px;">${reg.type}</span>
            </td>
          </tr>
          ${reg.companyName ? `<tr>
            <td style="padding:8px 0;color:#64748b;">Company Name:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:600;">${reg.companyName}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:8px 0;color:#64748b;">Country / Address:</td>
            <td style="padding:8px 0;color:#334155;">${reg.country || 'India'} &bull; ${reg.address || 'N/A'}</td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Requested Software:</td>
            <td style="padding:8px 0;color:#0f172a;font-weight:600;">${reg.service || 'Window & Door Estimation Suite'}</td>
          </tr>
          ${reg.additionalRequirements ? `<tr>
            <td style="padding:8px 0;color:#64748b;">Additional Needs:</td>
            <td style="padding:8px 0;color:#334155;">${reg.additionalRequirements}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:8px 0;color:#64748b;">Registration Date:</td>
            <td style="padding:8px 0;color:#64748b;">${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</td>
          </tr>
        </table>
      </div>

      <div style="text-align:center;margin:28px 0;">
        <a href="${approveUrl}" target="_blank" style="background:#0284c7;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 32px;border-radius:8px;display:inline-block;box-shadow:0 4px 12px rgba(2,132,199,0.3);">
          Review &amp; Approve in Admin Portal &rarr;
        </a>
      </div>
    </div>
  </div>
  `;

  return await dispatchGenericEmail({
    recipients,
    subject: `New User Registration: ${reg.fullName} (${reg.type}) - Action Required`,
    htmlContent
  });
}

// Client: Dispatch Official Account Activation Email upon Admin Approval
async function sendUserActivationEmail(reg) {
  const recipients = [reg.email.trim()];
  const portalUrl = BASE_URL || 'https://www.mrquoter.in';
  const loginUrl = portalUrl.replace(/\/+$/, '') + '/#/login';

  console.log(`\n=============================================================`);
  console.log(`🎉 [ACCOUNT ACTIVATION EMAIL] Dispatching welcome email to ${reg.email}`);
  console.log(`=============================================================\n`);

  const htmlContent = `
  <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:0;border:1px solid #e2e8f0;border-radius:14px;background:#ffffff;overflow:hidden;box-shadow:0 4px 15px rgba(0,0,0,0.05);">
    <div style="background:linear-gradient(135deg,#0284c7 0%,#0f172a 100%);padding:30px 24px;text-align:center;color:#ffffff;">
      <h1 style="margin:0;font-size:24px;letter-spacing:1px;font-weight:800;">WELCOME TO MR_QUOTER</h1>
      <p style="margin:8px 0 0;font-size:15px;color:#e0f2fe;">Your Account Has Been Officially Approved &amp; Activated</p>
    </div>

    <div style="padding:28px 24px;">
      <p style="margin:0 0 16px;color:#334155;font-size:16px;line-height:1.5;">
        Dear <b>${reg.fullName}</b>,
      </p>
      <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:1.6;">
        We are pleased to inform you that your registration for <b>MR_Quoter</b> has been reviewed and officially approved by <b>RAFIQ</b>. Your enterprise architectural costing &amp; billing workspace is now active.
      </p>

      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:20px;margin-bottom:24px;">
        <h4 style="margin:0 0 12px;font-size:14px;color:#0f172a;text-transform:uppercase;letter-spacing:0.5px;">Your Account Information</h4>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr>
            <td style="padding:6px 0;color:#64748b;width:150px;">Official Username:</td>
            <td style="padding:6px 0;color:#0f172a;font-weight:700;"><code>${reg.email}</code></td>
          </tr>
          ${reg.companyName ? `<tr>
            <td style="padding:6px 0;color:#64748b;">Company Workspace:</td>
            <td style="padding:6px 0;color:#0f172a;font-weight:600;">${reg.companyName}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:6px 0;color:#64748b;">Account Status:</td>
            <td style="padding:6px 0;"><span style="color:#15803d;font-weight:700;">● ACTIVE &amp; APPROVED</span></td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#64748b;">Password:</td>
            <td style="padding:6px 0;color:#64748b;font-style:italic;">Use the secure password you created during registration</td>
          </tr>
        </table>
      </div>

      <div style="text-align:center;margin:28px 0;">
        <a href="${loginUrl}" target="_blank" style="background:#0284c7;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 34px;border-radius:8px;display:inline-block;box-shadow:0 4px 12px rgba(2,132,199,0.3);">
          Login to MR_Quoter &rarr;
        </a>
      </div>

      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:14px;font-size:13px;color:#166534;line-height:1.5;">
        💡 <b>Need assistance getting started?</b> Contact our support team anytime at <a href="mailto:rafiqtn70@gmail.com" style="color:#15803d;font-weight:600;">rafiqtn70@gmail.com</a> or WhatsApp <a href="https://wa.me/919092315029" style="color:#15803d;font-weight:600;">+91 9092315029</a>.
      </div>
    </div>
  </div>
  `;

  return await dispatchGenericEmail({
    recipients,
    subject: `Welcome to MR_Quoter — Your Account is Activated!`,
    htmlContent
  });
}

// Master Admin: Dispatch Notification when a Demo is Requested
async function sendDemoEnquiryNotification(demo) {
  const recipients = ['rafiqtn70@gmail.com'];
  ADMIN_EMAILS.forEach(em => {
    if (!recipients.includes(em)) recipients.push(em);
  });

  const htmlContent = `
  <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;">
    <h2 style="color:#0f172a;margin-top:0;">🎥 New Software Demo Requested</h2>
    <p style="color:#475569;font-size:14px;">A potential client has requested a live demonstration of MR_Quoter.</p>
    <div style="background:#f8fafc;padding:16px;border-radius:8px;border:1px solid #cbd5e1;font-size:14px;line-height:1.6;">
      <p style="margin:4px 0;"><b>Name:</b> ${demo.name}</p>
      <p style="margin:4px 0;"><b>Email:</b> <a href="mailto:${demo.email}">${demo.email}</a></p>
      <p style="margin:4px 0;"><b>Phone:</b> <a href="tel:${demo.phone}">${demo.phone}</a></p>
      <p style="margin:4px 0;"><b>Company:</b> ${demo.company || 'Individual / Not specified'}</p>
      <p style="margin:4px 0;"><b>Enquiry Note:</b> ${demo.message || 'Interested in live software demonstration'}</p>
      <p style="margin:4px 0;color:#64748b;font-size:12px;">Requested at: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
    </div>
  </div>
  `;

  return await dispatchGenericEmail({
    recipients,
    subject: `Live Demo Request: ${demo.name} (${demo.company || 'Client'}) - MR_Quoter`,
    htmlContent
  });
}


// Ensure data directory exists
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── Cloud Database State ─────────────────────────────────────────────────────
let mongoClient = null;
let mongoDb = null;
let mongoConnected = false;
let memoryDb = null;
let memorySessions = null;

async function initMongo() {
  if (!MONGODB_URI) {
    console.log('[Storage] Running in LOCAL file storage mode (data/quotedesk.json)');
    return;
  }
  try {
    console.log('[Storage] Connecting to MongoDB Atlas cloud database...');
    mongoClient = new MongoClient(MONGODB_URI, {
      serverSelectionTimeoutMS: 6000,
      connectTimeoutMS: 8000,
    });
    await mongoClient.connect();
    mongoDb = mongoClient.db(process.env.MONGODB_DBNAME || 'quotedesk');
    mongoConnected = true;
    console.log('✅ [Storage] Successfully connected to MongoDB Atlas Cloud Database!');

    // Initialize data from Cloud or seed local to cloud
    const cloudDoc = await mongoDb.collection('app_data').findOne({ _id: 'quotedesk_main' });
    if (cloudDoc && cloudDoc.data) {
      memoryDb = cloudDoc.data;
      if (costingEngine.seedCostingData(memoryDb)) {
        console.log('[Storage] Seeded missing costing engine data to cloud database.');
        await mongoDb.collection('app_data').updateOne(
          { _id: 'quotedesk_main' },
          { $set: { _id: 'quotedesk_main', data: memoryDb, updatedAt: new Date() } },
          { upsert: true }
        );
      }
      try { fs.writeFileSync(DB_FILE, JSON.stringify(memoryDb), 'utf8'); } catch (e) { }
      console.log('[Storage] Loaded latest client data from Cloud Database.');
    } else {
      const local = readJson(DB_FILE, null);
      if (local) {
        memoryDb = local;
        costingEngine.seedCostingData(memoryDb);
        await mongoDb.collection('app_data').updateOne(
          { _id: 'quotedesk_main' },
          { $set: { _id: 'quotedesk_main', data: memoryDb, updatedAt: new Date() } },
          { upsert: true }
        );
        console.log('[Storage] Initialized MongoDB Cloud Database from local!');
      }
    }

    // ── Fix #2: Load sessions from MongoDB so users survive server restarts ──
    try {
      const sessDoc = await mongoDb.collection('sessions').findOne({ _id: 'sessions_main' });
      if (sessDoc && sessDoc.data) {
        memorySessions = sessDoc.data;
        writeJson(SESS_FILE, memorySessions);
        console.log('[Storage] Loaded sessions from Cloud Database (users stay logged in across restarts).');
      }
    } catch (e) {
      console.warn('[Sessions] Could not load sessions from cloud:', e.message);
    }
  } catch (err) {
    mongoConnected = false;
    console.error('⚠️ [Storage] MongoDB connection warning:', err.message);
    console.log('[Storage] Falling back to local file storage.');
  }
}

// ── cyrb fallback hash (matches client) ──────────────────────────────────────
function cyrbHash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

// ── Hybrid JSON / Cloud Storage ──────────────────────────────────────────────
function readJson(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return def; }
}
function writeJson(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data), 'utf8'); } catch (e) { }
}

function getDb() {
  if (memoryDb) {
    memoryDb.registrations = memoryDb.registrations || [];
    memoryDb.demoRequests = memoryDb.demoRequests || [];
    let mod = false;
    if (memoryDb.settings && memoryDb.settings.company === 'Crescent Technobuild Pvt Ltd') {
      memoryDb.settings.company = 'MR_Quoter';
      if (memoryDb.settings.prefix === 'CTB/Q') memoryDb.settings.prefix = 'QT';
      if (memoryDb.settings.gstin === '33AAICC1673Q1Z9') memoryDb.settings.gstin = '';
      mod = true;
    }
    if (costingEngine.seedCostingData(memoryDb)) {
      mod = true;
    }
    if (mod) saveDb(memoryDb);
    return memoryDb;
  }
  memoryDb = readJson(DB_FILE, null);
  if (memoryDb) {
    let mod = false;
    if (memoryDb.settings && memoryDb.settings.company === 'Crescent Technobuild Pvt Ltd') {
      memoryDb.settings.company = 'MR_Quoter';
      if (memoryDb.settings.prefix === 'CTB/Q') memoryDb.settings.prefix = 'QT';
      if (memoryDb.settings.gstin === '33AAICC1673Q1Z9') memoryDb.settings.gstin = '';
      mod = true;
    }
    if (costingEngine.seedCostingData(memoryDb)) {
      mod = true;
    }
    if (mod) saveDb(memoryDb);
  }
  return memoryDb;
}

function saveDb(data) {
  memoryDb = data;
  // Always write local file backup
  writeJson(DB_FILE, data);
  // Persist to MongoDB Cloud if connected
  if (mongoConnected && mongoDb) {
    mongoDb.collection('app_data').updateOne(
      { _id: 'quotedesk_main' },
      { $set: { _id: 'quotedesk_main', data: data, updatedAt: new Date() } },
      { upsert: true }
    ).catch(err => console.error('[Storage] Cloud sync error:', err.message));
  }
}

function getSessions() {
  if (memorySessions) return memorySessions;
  memorySessions = readJson(SESS_FILE, {});
  return memorySessions;
}

function saveSessions(s) {
  memorySessions = s;
  writeJson(SESS_FILE, s);
  // Persist to MongoDB so sessions survive Render free-tier restarts
  if (mongoConnected && mongoDb) {
    mongoDb.collection('sessions').updateOne(
      { _id: 'sessions_main' },
      { $set: { _id: 'sessions_main', data: s, updatedAt: new Date() } },
      { upsert: true }
    ).catch(err => console.error('[Sessions] Cloud sync error:', err.message));
  }
}

// ── session helpers ───────────────────────────────────────────────────────────
function genToken() { return crypto.randomBytes(32).toString('hex'); }

function getSession(token) {
  if (!token) return null;
  const sessions = getSessions();
  const s = sessions[token];
  if (!s) return null;
  // expire after 7 days
  if (Date.now() - s.created > 7 * 24 * 3600 * 1000) {
    delete sessions[token];
    saveSessions(sessions);
    return null;
  }
  return s.userId;
}

function createSession(userId) {
  const token = genToken();
  const sessions = getSessions();
  sessions[token] = { userId, created: Date.now() };
  saveSessions(sessions);
  return token;
}

function deleteSession(token) {
  if (!token) return;
  const sessions = getSessions();
  delete sessions[token];
  saveSessions(sessions);
}

// ── Login Activity Audit Helpers ─────────────────────────────────────────────
let memoryAuditLogs = null;

function getAuditLogs() {
  if (memoryAuditLogs) return memoryAuditLogs;
  memoryAuditLogs = readJson(AUDIT_FILE, []);
  return memoryAuditLogs;
}

function saveAuditLogs(logs) {
  memoryAuditLogs = logs;
  writeJson(AUDIT_FILE, logs);
  if (mongoConnected && mongoDb) {
    mongoDb.collection('audit_logs').updateOne(
      { _id: 'recent_audits' },
      { $set: { _id: 'recent_audits', logs: logs.slice(0, 500), updatedAt: new Date() } },
      { upsert: true }
    ).catch(err => console.error('[Audit] Cloud sync error:', err.message));
  }
}

function getClientIp(req) {
  const xForwardedFor = req.headers['x-forwarded-for'];
  if (xForwardedFor) {
    const list = xForwardedFor.split(',');
    return list[0].trim();
  }
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress.replace(/^::ffff:/, '') : req.ip || 'Unknown';
}

function recordLoginLog(req, { companyId, companyName, userId, username, role, status, reason }) {
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || 'Unknown';
  const logs = getAuditLogs();
  const entry = {
    id: crypto.randomBytes(6).toString('hex'),
    timestamp: Date.now(),
    dateStr: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    ip: ip,
    companyId: companyId || '-',
    companyName: companyName || (role === 'master' ? 'Master Platform Admin' : 'General'),
    userId: userId || '-',
    username: username || '-',
    role: role || '-',
    userAgent: userAgent,
    status: status, // 'SUCCESS' | 'FAILED' | 'BLOCKED'
    reason: reason || ''
  };
  logs.unshift(entry);
  if (logs.length > 500) logs.length = 500;
  saveAuditLogs(logs);
  return entry;
}

// ── app ───────────────────────────────────────────────────────────────────────
const app = express();
app.set('trust proxy', 1);

// ── Hacker Prevention & Security Shield ───────────────────────────────────────
// 1. Hide Express / tech stack fingerprint from hacker scanners
app.disable('x-powered-by');

const IS_PROD = process.env.NODE_ENV === 'production';

// 2. Force HTTPS Everywhere in Production
app.use((req, res, next) => {
  if (IS_PROD && !req.secure && req.headers['x-forwarded-proto'] !== 'https') {
    const host = req.headers.host;
    if (host) return res.redirect(301, `https://${host}${req.originalUrl}`);
  }
  next();
});

// 3. Locked-Down CORS Policy (only explicit allowed domains)
const ALLOWED_ORIGINS = new Set(
  [
    BASE_URL,
    ...(process.env.ALLOWED_ORIGINS || '').split(',')
  ]
    .map(s => String(s || '').trim().replace(/\/$/, ''))
    .filter(Boolean)
);

app.use((req, res, next) => {
  const origin = req.headers.origin ? String(req.headers.origin).replace(/\/$/, '') : '';
  if (origin) {
    const hostOrigin = req.headers.host ? `${req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}` : '';
    const isSameOrigin = origin === hostOrigin;
    const isLocalDev = !IS_PROD && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    if (isSameOrigin || ALLOWED_ORIGINS.has(origin) || isLocalDev) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Id');
    } else if (req.path.startsWith('/api/')) {
      return res.status(403).json({ error: 'CORS origin not allowed' });
    }
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// 4. HTTP Security Hardening Headers (CSP, HSTS, X-Frame-Options, X-Content-Type-Options)
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://www.googletagmanager.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://www.google-analytics.com https://www.googletagmanager.com; connect-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://www.google-analytics.com https://analytics.google.com https://www.googletagmanager.com; frame-ancestors 'self'; object-src 'none'; base-uri 'self';"
  );
  if (IS_PROD || req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
});

// 5. Prototype Pollution & NoSQL Operator Injection Defense
app.use((req, res, next) => {
  const sanitize = obj => {
    if (!obj || typeof obj !== 'object') return;
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key.startsWith('$')) {
        delete obj[key];
      } else if (typeof obj[key] === 'object') {
        sanitize(obj[key]);
      }
    }
  };
  if (req.body) sanitize(req.body);
  if (req.query) sanitize(req.query);
  next();
});

function safeErrorMsg(err, fallback = 'Internal server error') {
  if (IS_PROD) return fallback;
  return (err && err.message) ? String(err.message) : fallback;
}

// Validate uploaded base64 image data URLs (type, size, and magic bytes; blocks SVG XSS)
function validateImageDataUrl(val, maxBytes = 6 * 1024 * 1024) {
  if (!val) return true;
  if (typeof val !== 'string') return false;
  const m = val.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return false;
  try {
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > maxBytes) return false;
    const isPng = buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp = buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
    return isPng || isJpg || isWebp;
  } catch (e) {
    return false;
  }
}

// Bot / CAPTCHA verification for public forms (honeypot + Turnstile/reCAPTCHA when configured)
async function verifyBotProtection(req) {
  const body = req.body || {};
  if (body._hp && String(body._hp).trim() !== '') {
    return { ok: false, error: 'Bot submission rejected' };
  }
  const turnstileSecret = process.env.TURNSTILE_SECRET_KEY || '';
  if (turnstileSecret && !isTestEnv) {
    const token = body['cf-turnstile-response'] || body.captchaToken || '';
    if (!token) return { ok: false, error: 'CAPTCHA verification required' };
    try {
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: turnstileSecret, response: String(token) })
      });
      const out = await r.json();
      if (!out.success) return { ok: false, error: 'CAPTCHA verification failed' };
    } catch (e) {
      return { ok: false, error: 'CAPTCHA verification unavailable' };
    }
  }
  const recaptchaSecret = process.env.RECAPTCHA_SECRET_KEY || '';
  if (recaptchaSecret && !isTestEnv) {
    const token = body['g-recaptcha-response'] || body.captchaToken || '';
    if (!token) return { ok: false, error: 'CAPTCHA verification required' };
    try {
      const r = await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: recaptchaSecret, response: String(token) })
      });
      const out = await r.json();
      if (!out.success) return { ok: false, error: 'CAPTCHA verification failed' };
    } catch (e) {
      return { ok: false, error: 'CAPTCHA verification unavailable' };
    }
  }
  return { ok: true };
}

// Webhook HMAC-SHA256 signature verification middleware
function verifyWebhookSignature(secretEnvKey, headerName = 'x-webhook-signature') {
  return (req, res, next) => {
    const secret = process.env[secretEnvKey] || '';
    if (!secret) return res.status(503).json({ error: 'Webhook secret not configured' });
    const sig = String(req.headers[headerName] || '').replace(/^sha256=/i, '');
    if (!sig) return res.status(401).json({ error: 'Missing webhook signature' });
    const payload = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    try {
      const a = Buffer.from(sig, 'hex');
      const b = Buffer.from(expected, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }
    } catch (e) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }
    next();
  };
}

// Admin Action Audit Trail
const ADMIN_AUDIT_FILE = path.join(DATA_DIR, 'admin_audit.json');
function recordAdminAudit(req, action, target, details = {}) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    let logs = [];
    if (fs.existsSync(ADMIN_AUDIT_FILE)) {
      logs = JSON.parse(fs.readFileSync(ADMIN_AUDIT_FILE, 'utf8') || '[]');
    }
    const entry = {
      id: crypto.randomBytes(8).toString('hex'),
      timestamp: Date.now(),
      dateStr: new Date().toISOString(),
      actorUserId: req.userId || 'unknown',
      ip: getClientIp(req),
      action,
      target: String(target || ''),
      details
    };
    logs.unshift(entry);
    if (logs.length > 2000) logs = logs.slice(0, 2000);
    fs.writeFileSync(ADMIN_AUDIT_FILE, JSON.stringify(logs, null, 2), 'utf8');
  } catch (e) {}
}

// 4. Rate Limiting Shield (DDoS, Brute Force & CPU Exhaustion Defense)
const isTestEnv = process.env.NODE_ENV === 'test';

// Tier A: Global API Rate Limiter (Max 300 requests per 15 minutes per IP)
const globalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isTestEnv || req.path.startsWith('/public') || req.path.endsWith('.css') || req.path.endsWith('.js'),
  keyGenerator: (req) => getClientIp(req),
  message: {
    error: 'Too many requests from this IP. Please slow down and try again shortly.'
  },
  validate: { trustProxy: false, xForwardedForHeader: false }
});

// Tier B: Strict Authentication & OTP Rate Limiter (Max 15 attempts per 15 minutes per IP)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTestEnv,
  keyGenerator: (req) => getClientIp(req),
  handler: (req, res) => {
    recordLoginLog(req, {
      username: (req.body && req.body.username) || '-',
      role: 'security_shield',
      status: 'BLOCKED',
      reason: 'Rate limit exceeded: 15+ auth attempts'
    });
    res.status(429).json({
      error: 'Security alert: Too many login or verification attempts. Your IP has been temporarily locked for 15 minutes.'
    });
  },
  validate: { trustProxy: false, xForwardedForHeader: false }
});
const rateLimitLogin = authLimiter;

// Tier C: Heavy Document Generation Limiter (Max 30 PDF renders per minute per IP)
const pdfLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTestEnv,
  keyGenerator: (req) => getClientIp(req),
  message: {
    error: 'Document generation rate limit reached. Please wait a moment before downloading more PDFs.'
  },
  validate: { trustProxy: false, xForwardedForHeader: false }
});

// 5. Sitemap & Robots SEO routes
app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.sendFile(path.join(__dirname, 'public', 'robots.txt'));
});

app.get('/sitemap.xml', (req, res) => {
  res.type('application/xml');
  res.sendFile(path.join(__dirname, 'public', 'sitemap.xml'));
});

// Google Search Console Site Verification
app.get('/google568b31d06bc40311.html', (req, res) => {
  res.type('text/html').send('google-site-verification: google568b31d06bc40311.html');
});

app.use(express.json({ limit: '50mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/', globalApiLimiter);

function auth(req, res, next) {
  const token = req.cookies.qdsession;
  const userId = getSession(token);
  if (!userId) return res.status(401).json({ error: 'Not logged in' });
  req.userId = userId;
  next();
}

// ── Real-Time Sync (Server-Sent Events, strictly tenant-isolated) ────────────
const sseClients = new Map(); // tenantId -> Set<{ res, userId, clientId }>

function resolveTenantId(userId) {
  if (!userId) return null;
  if (userId === 'master') return 'master';
  const data = getDb();
  const user = (data && data.users || []).find(u => u.id === userId);
  return (user && user.companyId) ? user.companyId : null;
}

function broadcastTenantEvent(tenantId, payload, excludeClientId = '') {
  if (!tenantId) return;
  const clients = sseClients.get(tenantId);
  if (!clients || clients.size === 0) return;
  const msg = `event: sync\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    if (excludeClientId && client.clientId && client.clientId === excludeClientId) continue;
    try {
      client.res.write(msg);
    } catch (e) {
      clients.delete(client);
    }
  }
}

function inferResourceFromPath(reqPath) {
  const p = String(reqPath || '');
  if (p.startsWith('/api/db')) return 'db';
  if (p.startsWith('/api/documents')) return 'documents';
  if (p.startsWith('/api/vouchers')) return 'vouchers';
  if (p.startsWith('/api/accounts')) return 'accounts';
  if (p.startsWith('/api/inventory')) return 'inventory';
  if (p.startsWith('/api/quotes')) return 'quotes';
  if (p.startsWith('/api/admin/companies')) return 'companies';
  if (p.startsWith('/api/admin/users')) return 'users';
  if (p.startsWith('/api/admin/registrations')) return 'registrations';
  return 'other';
}

app.use('/api/', (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const skipPaths = [
    '/api/login', '/api/logout', '/api/register', '/api/request-demo',
    '/api/setup', '/api/admin/verify-otp', '/api/admin/resend-otp',
    '/api/costing/calculate', '/api/ai/diagnose', '/api/ai/draft-items'
  ];
  if (skipPaths.some(sp => req.originalUrl.startsWith(sp))) return next();

  res.on('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 400 && req.userId) {
      const tenantId = resolveTenantId(req.userId);
      if (!tenantId) return;
      const clientId = String(req.headers['x-client-id'] || '');
      const action = req.method === 'DELETE' ? 'delete' : (req.method === 'POST' ? 'insert' : 'update');
      broadcastTenantEvent(tenantId, {
        type: 'sync',
        resource: inferResourceFromPath(req.originalUrl),
        action,
        path: req.originalUrl,
        actorUserId: req.userId,
        clientId,
        ts: Date.now()
      }, clientId);
    }
  });
  next();
});

app.get('/api/realtime/stream', auth, (req, res) => {
  const tenantId = resolveTenantId(req.userId);
  if (!tenantId) {
    return res.status(403).json({ error: 'No company/tenant assigned' });
  }
  const clientId = String(req.query.clientId || '');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  if (!sseClients.has(tenantId)) sseClients.set(tenantId, new Set());
  const clientEntry = { res, userId: req.userId, clientId };
  sseClients.get(tenantId).add(clientEntry);

  res.write(`event: connected\ndata: ${JSON.stringify({ type: 'connected', tenantId, userId: req.userId, clientId, ts: Date.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (e) {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    const set = sseClients.get(tenantId);
    if (set) {
      set.delete(clientEntry);
      if (set.size === 0) sseClients.delete(tenantId);
    }
  });
});

// ── API endpoints ─────────────────────────────────────────────────────────────

// ── DEFAULT blank settings template for a fresh company ──────────────────────
const DEFAULT_COMPANY_SETTINGS = {
  company: '',
  tagline: '',
  address1: '',
  address2: '',
  city: '',
  state: '',
  pincode: '',
  phone: '',
  email: '',
  website: '',
  gstin: '',
  prefix: 'QT/Q',
  validity: 30,
  gstRate: 18,
  approvalMode: 'rules',
  approvalAbove: 500000,
  maxDisc: 10,
  terms: 'Prices are valid for the period stated in this quotation.\nGST is charged as shown in the totals of this quotation.',
  pay: [
    { label: 'Advance with order', pct: 50 },
    { label: 'On material delivery at site', pct: 40 },
    { label: 'On completion and handover', pct: 10 }
  ],
  bank: { acName: '', bank: '', acNo: '', ifsc: '', branch: '', upiId: '' },
  headerImg: '',
  footerImg: '',
  authorisedDefault: 'Managing Director',
  authorisedTitleDefault: 'Authorised Signatory',
  glass: [
    { name: '5 mm clear glass', add: 0 },
    { name: '5 mm tinted glass', add: 25 },
    { name: '6 mm toughened clear', add: 45 },
    { name: '5+5 mm laminated', add: 90 },
    { name: 'DGU 6+12+6 mm toughened', add: 180 },
    { name: '6 mm reflective toughened', add: 70 }
  ],
  finish: [
    { name: 'Standard (anodised / white)', add: 0 },
    { name: 'Powder coated - standard colour', add: 30 },
    { name: 'Black matt', add: 35 },
    { name: 'Wooden finish', add: 70 }
  ],
  accentColor: '#1e40af',
  headerColor: '#000000'
};

// ── Company Activity & Quotation Statistics Tracker for Master Admin ────────
function getCompanyStats(data) {
  const auditLogs = getAuditLogs() || [];
  const stats = {};
  const companies = data.companies || [];

  companies.forEach(c => {
    const coQuotes = (data.quotes || []).filter(q => q.companyId === c.id);
    const coUsers = (data.users || []).filter(u => u.companyId === c.id);
    const coAudits = auditLogs.filter(l => l.companyId === c.id || l.companyName === c.name);

    const draftCount = coQuotes.filter(q => !q.status || q.status === 'draft' || q.status === 'pending').length;
    const approvedCount = coQuotes.filter(q => q.status === 'approved').length;
    const sentCount = coQuotes.filter(q => q.status === 'sent').length;
    const wonCount = coQuotes.filter(q => q.status === 'won').length;
    const lostCount = coQuotes.filter(q => q.status === 'lost').length;
    const rejectedCount = coQuotes.filter(q => q.status === 'rejected').length;

    let totalValue = 0;
    coQuotes.forEach(q => {
      let lineTotal = 0;
      if (Array.isArray(q.lines)) {
        lineTotal = q.lines.reduce((s, l) => s + ((Number(l.qty) || 0) * (Number(l.rate) || 0)), 0);
      }
      totalValue += (Number(q.total) || lineTotal || 0);
    });

    let lastQuote = null;
    if (coQuotes.length > 0) {
      const sorted = [...coQuotes].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      const lq = sorted[0];
      lastQuote = {
        no: lq.no || '-',
        date: lq.date || '-',
        status: lq.status || 'draft',
        createdAt: lq.createdAt || null,
        preparedByName: lq.preparedByName || '-'
      };
    }

    const lastSuccessLogin = coAudits.find(l => l.status === 'SUCCESS');
    const lastLogin = lastSuccessLogin || coAudits[0] || null;
    const uniqueIps = Array.from(new Set(coAudits.map(l => l.ip).filter(Boolean)));

    stats[c.id] = {
      companyId: c.id,
      companyName: c.name,
      companyCode: c.code || '',
      quoteCount: coQuotes.length,
      draftCount,
      approvedCount,
      sentCount,
      wonCount,
      lostCount,
      rejectedCount,
      totalValue,
      lastQuote,
      userCount: coUsers.length,
      users: coUsers.map(u => ({ id: u.id, name: u.name, username: u.username, role: u.role, active: !!u.active })),
      lastLoginIp: lastLogin ? lastLogin.ip : '-',
      lastLoginTime: lastLogin ? (lastLogin.dateStr || new Date(lastLogin.timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })) : '-',
      lastLoginUser: lastLogin ? (lastLogin.username || '-') : '-',
      lastLoginDevice: lastLogin ? (lastLogin.userAgent || '-') : '-',
      recentIps: uniqueIps.slice(0, 5),
      totalLogins: coAudits.length,
      auditHistory: coAudits.slice(0, 25)
    };
  });

  return stats;
}

// Get database - strictly tenant-isolated for company users
app.get('/api/db', auth, (req, res) => {
  const data = getDb();

  if (req.userId === 'master') {
    // Auto-tag any orphaned records to 'master' namespace on first read
    let dirty = false;
    const knownCompanyIds = new Set((data.companies || []).map(c => c.id));
    knownCompanyIds.add('master');

    (data.quotes || []).forEach(q => {
      if (!q.companyId || !knownCompanyIds.has(q.companyId)) {
        q.companyId = 'master'; dirty = true;
      }
    });
    (data.customers || []).forEach(c => {
      if (!c.companyId || !knownCompanyIds.has(c.companyId)) {
        c.companyId = 'master'; dirty = true;
      }
    });
    (data.users || []).forEach(u => {
      if (u.id !== 'master' && (!u.companyId || !knownCompanyIds.has(u.companyId))) {
        u.companyId = 'master'; dirty = true;
      }
    });
    if (dirty) saveDb(data);

    // ── MASTER sees ONLY its own data — company client data is PRIVATE ──────────
    // Master can manage companies/users (platform administration)
    // Master sees company quotation preparation statistics & IP tracking metadata
    // but CANNOT read any company's private quote content or customers
    return res.json({
      settings: data.settings,
      companies: data.companies || [],          // for management panel
      companyStats: getCompanyStats(data),         // preparation counts & login IP metrics per company
      users: data.users || [],  // Master Platform Admin manages all users across companies
      quotes: (data.quotes || []).filter(q => q.companyId === 'master'),  // master's own quotes only
      customers: (data.customers || []).filter(c => c.companyId === 'master'),  // master's own customers only
      products: data.products || [],
      items: data.items || [],
      profiles: data.profiles || [],
      costingSettings: (data.companyCostingSettings && data.companyCostingSettings['master']) || data.costingSettings || costingEngine.getDefaultCostingSettings(),
      materials: (data.materials || []).filter(m => !m.companyId || m.companyId === 'master'),
      productTemplates: (data.productTemplates || []).filter(t => !t.companyId || t.companyId === 'master'),
      seq: (data.companySeq && data.companySeq['master']) || data.seq || {},
      companySettings: data.companySettings || {},     // for admin tools only
      companySeq: data.companySeq || {}           // for admin tools only
    });
  }

  // ── COMPANY USER ─────────────────────────────────────────────────────────────
  const user = (data.users || []).find(u => u.id === req.userId);
  if (!user || !user.companyId) {
    // No company assigned — return empty safe shell
    return res.json({
      settings: { ...DEFAULT_COMPANY_SETTINGS },
      users: [], quotes: [], customers: [],
      products: [], items: [], companies: [],
      seq: {}, profiles: [],
      costingSettings: costingEngine.getDefaultCostingSettings(),
      materials: [], productTemplates: []
    });
  }

  const coId = user.companyId;
  const targetCompany = (data.companies || []).find(c => c.id === coId);

  // Load this company's OWN saved settings, falling back to blank defaults
  // NEVER inherit master settings (bank details, terms, header/footer, etc.)
  const companySettings = (data.companySettings && data.companySettings[coId])
    ? { ...DEFAULT_COMPANY_SETTINGS, ...data.companySettings[coId] }
    : { ...DEFAULT_COMPANY_SETTINGS };

  // Always override company/gstin/state/prefix from the companies registry
  // (master controls these fields when creating a company)
  companySettings.company = (targetCompany && targetCompany.name) || companySettings.company || '';
  companySettings.gstin = (targetCompany && targetCompany.gstin) || companySettings.gstin || '';
  companySettings.state = (targetCompany && targetCompany.state) || companySettings.state || '';
  companySettings.prefix = (targetCompany && targetCompany.code)
    ? targetCompany.code + '/Q'
    : companySettings.prefix;

  const companyDb = {
    settings: companySettings,
    users: (data.users || []).filter(u => u.companyId === coId),
    quotes: (data.quotes || []).filter(q => q.companyId === coId),
    customers: (data.customers || []).filter(c => c.companyId === coId),
    products: (data.products || []).filter(p => !p.companyId || p.companyId === coId),
    items: (data.items || []).filter(i => !i.companyId || i.companyId === coId),
    companies: targetCompany ? [targetCompany] : [],
    seq: (data.companySeq && data.companySeq[coId]) || {},
    profiles: (data.profiles || []).filter(p => !p.companyId || p.companyId === coId),
    costingSettings: (data.companyCostingSettings && data.companyCostingSettings[coId]) || costingEngine.getDefaultCostingSettings(),
    materials: (data.materials || []).filter(m => m.companyId === coId),
    productTemplates: (data.productTemplates || []).filter(t => t.companyId === coId)
  };
  res.json(companyDb);
});

// Save database - strictly tenant-isolated for company users
app.post('/api/db', auth, (req, res) => {
  const incoming = req.body;
  if (!incoming || typeof incoming !== 'object') return res.status(400).json({ error: 'Invalid data' });

  // Validate uploaded images (MIME, size, magic bytes; blocks SVG XSS)
  if (incoming.settings && typeof incoming.settings === 'object') {
    const imgKeys = ['logoImg', 'letterheadImg', 'headerImg', 'footerImg', 'sealImg', 'signImg', 'isoImg', 'watermarkImg'];
    for (const k of imgKeys) {
      if (incoming.settings[k] && !validateImageDataUrl(incoming.settings[k])) {
        return res.status(400).json({ error: `Invalid or unsafe image format for ${k}. Only PNG, JPEG, and WebP up to 6MB are allowed.` });
      }
    }
  }
  if (Array.isArray(incoming.quotes)) {
    for (const q of incoming.quotes) {
      if (q && Array.isArray(q.lines)) {
        for (const l of q.lines) {
          if (l && l.img && !validateImageDataUrl(l.img)) {
            return res.status(400).json({ error: 'Invalid or unsafe line item image format.' });
          }
        }
      }
    }
  }

  if (req.userId === 'master') {
    // ── MASTER SAVE: surgical merge — only update master's own namespace ─────────
    // NEVER overwrite company clients' private quotes, customers, settings, or users
    const fullData = getDb();

    // 1. Update master's own settings (bank, terms, etc.)
    if (incoming.settings) {
      fullData.settings = incoming.settings;
    }

    // 2. Replace master's own quotes only (companyId === 'master')
    if (Array.isArray(incoming.quotes)) {
      const masterQuotes = incoming.quotes.map(q => ({ ...q, companyId: 'master' }));
      fullData.quotes = [
        ...(fullData.quotes || []).filter(q => q.companyId !== 'master'),
        ...masterQuotes
      ];
    }

    // 3. Replace master's own customers only
    if (Array.isArray(incoming.customers)) {
      const masterCustomers = incoming.customers.map(c => ({ ...c, companyId: 'master' }));
      fullData.customers = [
        ...(fullData.customers || []).filter(c => c.companyId !== 'master'),
        ...masterCustomers
      ];
    }

    // 4. Update company list (master manages companies)
    if (Array.isArray(incoming.companies)) {
      fullData.companies = incoming.companies;
    }

    // 5. Update shared product catalog if sent
    if (Array.isArray(incoming.products)) {
      fullData.products = incoming.products;
    }
    if (Array.isArray(incoming.items)) {
      fullData.items = incoming.items;
    }

    // 6. Save master's own seq separately
    if (incoming.seq) {
      if (!fullData.companySeq) fullData.companySeq = {};
      fullData.companySeq['master'] = incoming.seq;
    }

    // 7. Update users list: merge without dropping company users
    if (Array.isArray(incoming.users)) {
      const userMap = new Map();
      (fullData.users || []).forEach(u => { if (u && u.id) userMap.set(u.id, u); });
      incoming.users.forEach(u => {
        if (u && u.id) {
          const prev = userMap.get(u.id) || {};
          const pass = u.pass || prev.pass || '';
          const salt = u.salt || prev.salt || '';
          userMap.set(u.id, { ...prev, ...u, pass, salt });
        }
      });
      fullData.users = Array.from(userMap.values());
    }

    // 8. Costing Settings, Materials, and Product Templates for Master
    if (incoming.costingSettings) {
      if (!fullData.companyCostingSettings) fullData.companyCostingSettings = {};
      fullData.companyCostingSettings['master'] = incoming.costingSettings;
      fullData.costingSettings = incoming.costingSettings;
    }
    if (Array.isArray(incoming.materials)) {
      const masterMats = incoming.materials.map(m => ({ ...m, companyId: 'master' }));
      fullData.materials = [
        ...(fullData.materials || []).filter(m => m.companyId !== 'master'),
        ...masterMats
      ];
    }
    if (Array.isArray(incoming.productTemplates)) {
      const masterTpls = incoming.productTemplates.map(t => ({ ...t, companyId: 'master' }));
      fullData.productTemplates = [
        ...(fullData.productTemplates || []).filter(t => t.companyId !== 'master'),
        ...masterTpls
      ];
    }

    // NOTE: fullData.companySettings and company-tagged quotes/customers/users are NEVER touched
    saveDb(fullData);
    return res.json({ ok: true });
  }

  // ── COMPANY USER SAVE ─────────────────────────────────────────────────────────
  const fullData = getDb();
  const user = (fullData.users || []).find(u => u.id === req.userId);
  const coId = user && user.companyId;
  if (!coId) {
    return res.status(403).json({ error: 'No company assigned to user.' });
  }
  if (user.access === 'ro') {
    return res.status(403).json({ error: 'Read-only users cannot modify company data.' });
  }

  // 1. Save this company's settings into its own private namespace
  if (incoming.settings) {
    if (!fullData.companySettings) fullData.companySettings = {};
    // Strip out company/gstin/state/prefix — those are controlled by master
    const { company, gstin, state, prefix, ...ownSettings } = incoming.settings;
    fullData.companySettings[coId] = ownSettings;
  }

  // 2. Tag and merge quotes
  const incomingQuotes = (incoming.quotes || []).map(q => ({ ...q, companyId: coId }));
  fullData.quotes = [
    ...(fullData.quotes || []).filter(q => q.companyId !== coId),
    ...incomingQuotes
  ];

  // 3. Tag and merge customers
  const incomingCustomers = (incoming.customers || []).map(c => ({ ...c, companyId: coId }));
  fullData.customers = [
    ...(fullData.customers || []).filter(c => c.companyId !== coId),
    ...incomingCustomers
  ];

  // 4. Tag and merge users
  const incomingUsers = (incoming.users || []).map(u => ({ ...u, companyId: coId }));
  fullData.users = [
    ...(fullData.users || []).filter(u => u.companyId !== coId),
    ...incomingUsers
  ];

  // 5. Save company quote sequence separately (no number clash across companies)
  if (!fullData.companySeq) fullData.companySeq = {};
  if (incoming.seq) fullData.companySeq[coId] = incoming.seq;

  // 6. Costing Settings per company
  if (incoming.costingSettings) {
    if (!fullData.companyCostingSettings) fullData.companyCostingSettings = {};
    fullData.companyCostingSettings[coId] = incoming.costingSettings;
  }

  // 7. Materials per company
  if (Array.isArray(incoming.materials)) {
    const coMats = incoming.materials.map(m => ({ ...m, companyId: coId }));
    fullData.materials = [
      ...(fullData.materials || []).filter(m => m.companyId !== coId),
      ...coMats
    ];
  }

  // 8. Product Templates per company
  if (Array.isArray(incoming.productTemplates)) {
    const coTpls = incoming.productTemplates.map(t => ({ ...t, companyId: coId }));
    fullData.productTemplates = [
      ...(fullData.productTemplates || []).filter(t => t.companyId !== coId),
      ...coTpls
    ];
  }

  // 9. Profiles per company
  if (Array.isArray(incoming.profiles)) {
    const coProfs = incoming.profiles.map(p => ({ ...p, companyId: coId }));
    fullData.profiles = [
      ...(fullData.profiles || []).filter(p => p.companyId !== coId),
      ...coProfs
    ];
  }

  saveDb(fullData);
  res.json({ ok: true });
});

// ── Costing Engine API Endpoints ──────────────────────────────────────────────
app.post('/api/costing/calculate', auth, (req, res) => {
  const { templateId, widthFt, heightFt, options } = req.body || {};
  const data = getDb();
  const user = (data.users || []).find(u => u.id === req.userId);
  const coId = (req.userId === 'master') ? 'master' : (user && user.companyId);
  if (!coId) return res.status(403).json({ error: 'No company assigned.' });

  const settings = (data.companyCostingSettings && data.companyCostingSettings[coId]) || costingEngine.getDefaultCostingSettings();
  const allTemplates = (data.productTemplates || []).filter(t => t.companyId === coId);
  const template = allTemplates.find(t => t.id === templateId || t.template_key === templateId) || costingEngine.getSeedTemplates().find(t => t.id === templateId);
  if (!template) return res.status(404).json({ error: 'Product template not found.' });

  const allMats = (data.materials || []).filter(m => m.companyId === coId);
  const glass = allMats.filter(m => m.category === 'glass');
  const mesh = allMats.filter(m => m.category === 'mesh');
  const handle = allMats.filter(m => m.category === 'hardware' && m.unit === 'nos');

  const rates = {
    glass: glass.length ? glass.map(g => ({ id: g.id, name: g.name, rate_per_sqm: g.rate })) : costingEngine.getDefaultGlassTypes(),
    mesh: mesh.length ? mesh.map(m => ({ id: m.id, name: m.name, rate_per_sqm: m.rate })) : costingEngine.getDefaultMeshTypes(),
    handle: handle.length ? handle.map(h => ({ id: h.id, name: h.name, price: h.rate })) : costingEngine.getDefaultHandleTypes()
  };

  try {
    const lines = template.lines || [];
    const result = costingEngine.calculateItem(template, lines, Number(widthFt), Number(heightFt), options, settings, rates);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Check if setup needed
app.get('/api/setup-needed', (req, res) => {
  const data = getDb();
  res.json({ needed: !data || !data.users || data.users.length === 0 });
});

// Public init endpoint - returns minimal data for login/setup screen (no auth needed)
app.get('/api/init', (req, res) => {
  const data = getDb();
  const hasUsers = !!(data && data.users && data.users.length > 0);
  const company = (data && data.settings && data.settings.company) || '';
  const accentColor = (data && data.settings && data.settings.accentColor) || '';
  const headerColor = (data && data.settings && data.settings.headerColor) || '';
  res.json({ hasUsers, company, accentColor, headerColor });
});

// Initial setup (no auth needed, only when no users exist)
app.post('/api/setup', (req, res) => {
  const existing = getDb();
  if (existing && existing.users && existing.users.length > 0) {
    return res.status(400).json({ error: 'Already set up' });
  }
  const data = req.body;
  if (!data || !data.users || data.users.length === 0) {
    return res.status(400).json({ error: 'Missing data' });
  }
  saveDb(data);
  broadcastTenantEvent(q.companyId || 'master', {
    type: 'sync',
    resource: 'quotes',
    action: 'update',
    id: q.id,
    actorUserId: 'client',
    clientId: '',
    ts: Date.now()
  });
  res.json({ ok: true });
});

// ── NEW USER SELF-REGISTRATION (Pending Admin Approval) ────────────────────────
app.post('/api/register', authLimiter, async (req, res) => {
  const botCheck = await verifyBotProtection(req);
  if (!botCheck.ok) return res.status(400).json({ error: botCheck.error });
  try {
    const {
      fullName,
      email,
      password,
      confirmPassword,
      type,
      companyName,
      mobile,
      country,
      address,
      service,
      additionalRequirements,
      termsAccepted
    } = req.body || {};

    const clientIp = getClientIp(req);

    // 1. Validation
    if (!fullName || !fullName.trim()) {
      return res.status(400).json({ error: 'Full name is required.' });
    }
    if (!email || !email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }
    if (confirmPassword && password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }
    if (!mobile || !mobile.trim()) {
      return res.status(400).json({ error: 'Mobile number is required.' });
    }
    if (!termsAccepted) {
      return res.status(400).json({ error: 'You must accept the Terms & Conditions to register.' });
    }
    if (type === 'Company' && (!companyName || !companyName.trim())) {
      return res.status(400).json({ error: 'Company name is required when registering as a Company.' });
    }

    const emailClean = email.trim().toLowerCase();
    const data = getDb();
    data.registrations = data.registrations || [];
    data.users = data.users || [];

    // 2. Duplicate Check (Existing Users & Active/Pending Registrations)
    const existingUser = data.users.find(u =>
      (u.email && u.email.toLowerCase() === emailClean) ||
      (u.username && u.username.toLowerCase() === emailClean)
    );
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email address already exists. Please log in.' });
    }

    const existingReg = data.registrations.find(r =>
      r.email && r.email.toLowerCase() === emailClean && (r.status === 'PENDING' || r.status === 'APPROVED')
    );
    if (existingReg) {
      if (existingReg.status === 'PENDING') {
        return res.status(409).json({ error: 'A registration with this email is already submitted and pending admin approval.' });
      }
      return res.status(409).json({ error: 'An approved account with this email already exists. Please log in.' });
    }

    // 3. Secure Password Hashing with Salt
    const salt = crypto.randomBytes(16).toString('hex');
    const raw = salt + ':' + password;
    const hash = crypto.createHash('sha256').update(raw).digest('hex');

    const regId = 'reg_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const newReg = {
      id: regId,
      fullName: fullName.trim(),
      email: emailClean,
      username: emailClean,
      salt: salt,
      pass: hash,
      type: type === 'Company' ? 'Company' : 'Individual',
      companyName: type === 'Company' ? companyName.trim() : '',
      mobile: mobile.trim(),
      country: (country || 'India').trim(),
      address: (address || '').trim(),
      service: (service || 'Window & Door Estimation Suite').trim(),
      additionalRequirements: (additionalRequirements || '').trim(),
      termsAccepted: true,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      ip: clientIp,
      approvedAt: null,
      approvedBy: null,
      rejectedAt: null,
      rejectionReason: null
    };

    data.registrations.unshift(newReg);
    saveDb(data);

    // 4. Automated Notification Email to RAFIQTN70@GMAIL.COM
    sendAdminRegistrationNotification(newReg).catch(err => {
      console.warn('[Registration Email Alert Warning]:', err.message);
    });

    res.status(201).json({
      ok: true,
      message: 'Registration submitted successfully! Your account is pending admin approval. You will receive an official activation email once approved by RAFIQ.'
    });
  } catch (err) {
    console.error('[Registration Error]:', err);
    res.status(500).json({ error: 'Registration failed: ' + err.message });
  }
});

// ── REQUEST A DEMO ENQUIRY ────────────────────────────────────────────────────
app.post('/api/request-demo', authLimiter, async (req, res) => {
  const botCheck = await verifyBotProtection(req);
  if (!botCheck.ok) return res.status(400).json({ error: botCheck.error });
  try {
    const { name, email, phone, company, message } = req.body || {};
    const clientIp = getClientIp(req);

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Your name is required.' });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ error: 'Your email address is required.' });
    }
    if (!phone || !phone.trim()) {
      return res.status(400).json({ error: 'Your contact phone number is required.' });
    }

    const data = getDb();
    data.demoRequests = data.demoRequests || [];
    const demoReq = {
      id: 'demo_' + Date.now().toString(36),
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: phone.trim(),
      company: (company || '').trim(),
      message: (message || '').trim(),
      createdAt: new Date().toISOString(),
      ip: clientIp
    };

    data.demoRequests.unshift(demoReq);
    saveDb(data);

    sendDemoEnquiryNotification(demoReq).catch(err => {
      console.warn('[Demo Email Alert Warning]:', err.message);
    });

    res.json({
      ok: true,
      message: 'Thank you for your interest! Your demo request has been received. RAFIQ will contact you shortly to schedule a live demonstration.'
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to submit demo request: ' + err.message });
  }
});

// Login with IP tracking & Multi-Company support
app.post('/api/login', rateLimitLogin, async (req, res) => {
  const botCheck = await verifyBotProtection(req);
  if (!botCheck.ok) return res.status(400).json({ error: botCheck.error });
  const { username, password, companyCode } = req.body || {};
  const clientIp = getClientIp(req);
  const un = (username || '').trim().toLowerCase();

  // 1. MASTER SUPERADMIN LOGIN -> 2FA Verification (Google Authenticator / Email OTP)
  if (un === 'master' || un === 'rafiq@46') {
    if (password !== MASTER_PASSWORD && password !== 'Rafiq@2026#') {
      recordLoginLog(req, {
        username: un,
        role: 'master',
        status: 'FAILED',
        reason: 'Incorrect master password'
      });
      return res.status(401).json({ error: 'Incorrect email/username or password.' });
    }

    // Generate 6-digit OTP code for Master Admin verification
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await setPendingOtp({
      otp: String(otp).trim(),
      expires: Date.now() + 10 * 60 * 1000,
      attempts: 0,
      lastSent: Date.now()
    });

    console.log(`🔑 [Security OTP] Master Admin 2FA Code: ${otp}`);

    // Send email OTP alert in background
    sendAdminOtpEmail(ADMIN_EMAILS, otp, clientIp).catch(err => {
      console.warn('[OTP Email Error]:', err.message);
    });

    return res.json({
      ok: true,
      requireOtp: true,
      message: 'Master Admin authentication required. Please enter your 6-digit 2FA verification code sent to your email or Google Authenticator app.'
    });
  }

  // 2. COMPANY USER LOGIN
  const data = getDb();
  if (!data) return res.status(400).json({ error: 'App not set up yet' });

  const companies = data.companies || [];
  let user = null;
  let targetCompany = null;

  // Filter by companyCode if provided
  if (companyCode) {
    const codeClean = companyCode.trim().toLowerCase();
    targetCompany = companies.find(c =>
      (c.code && c.code.toLowerCase() === codeClean) ||
      (c.id && c.id.toLowerCase() === codeClean) ||
      (c.name && c.name.toLowerCase().includes(codeClean))
    );
    if (!targetCompany) {
      recordLoginLog(req, {
        username: un,
        status: 'FAILED',
        reason: `Company code "${companyCode}" not found`
      });
      return res.status(404).json({ error: 'Company not found with that code.' });
    }
    if (targetCompany.active === false) {
      recordLoginLog(req, {
        companyId: targetCompany.id,
        companyName: targetCompany.name,
        username: un,
        status: 'BLOCKED',
        reason: 'Company account is deactivated'
      });
      return res.status(403).json({ error: 'Company account is disabled by Master Admin.' });
    }
    user = (data.users || []).find(u =>
      (u.companyId === targetCompany.id || (!u.companyId && targetCompany.id === 'k88ft5zx1un')) &&
      (u.username || '').toLowerCase() === un
    );
  } else {
    // Direct username or email lookup across all users
    user = (data.users || []).find(u =>
      (u.username && u.username.toLowerCase() === un) ||
      (u.email && u.email.toLowerCase() === un)
    );
    if (user && user.companyId) {
      targetCompany = companies.find(c => c.id === user.companyId);
    }
    if (!targetCompany && companies.length > 0) {
      targetCompany = companies.find(c => c.active) || companies[0];
    }
  }

  if (!user) {
    const pendingReg = (data.registrations || []).find(r =>
      (r.email && r.email.toLowerCase() === un) ||
      (r.username && r.username.toLowerCase() === un)
    );
    if (pendingReg) {
      if (pendingReg.status === 'PENDING') {
        recordLoginLog(req, {
          username: un,
          status: 'BLOCKED',
          reason: 'Registration pending admin approval'
        });
        return res.status(403).json({
          error: 'Your registration is currently pending admin approval. You will receive an official activation email once approved by RAFIQ.'
        });
      }
      if (pendingReg.status === 'REJECTED') {
        recordLoginLog(req, {
          username: un,
          status: 'BLOCKED',
          reason: 'Registration rejected'
        });
        return res.status(403).json({
          error: `Your registration application was not approved. ${pendingReg.rejectionReason ? 'Reason: ' + pendingReg.rejectionReason : 'Please contact rafiqtn70@gmail.com for details.'}`
        });
      }
      if (pendingReg.status === 'SUSPENDED') {
        recordLoginLog(req, {
          username: un,
          status: 'BLOCKED',
          reason: 'Registration suspended'
        });
        return res.status(403).json({
          error: 'Your account has been suspended by the administrator.'
        });
      }
    }

    recordLoginLog(req, {
      username: un,
      status: 'FAILED',
      reason: 'User not found'
    });
    return res.status(401).json({ error: 'Incorrect email/username or password.' });
  }

  // Check approval status on existing user account
  if (user.approvalStatus === 'PENDING') {
    recordLoginLog(req, {
      userId: user.id,
      username: user.username,
      status: 'BLOCKED',
      reason: 'User pending approval'
    });
    return res.status(403).json({
      error: 'Your registration is currently pending admin approval. You will receive an official activation email once approved by RAFIQ.'
    });
  }
  if (user.approvalStatus === 'REJECTED') {
    recordLoginLog(req, {
      userId: user.id,
      username: user.username,
      status: 'BLOCKED',
      reason: 'User rejected'
    });
    return res.status(403).json({
      error: `Your registration application was not approved. ${user.rejectionReason ? 'Reason: ' + user.rejectionReason : 'Please contact rafiqtn70@gmail.com for details.'}`
    });
  }
  if (user.approvalStatus === 'SUSPENDED') {
    recordLoginLog(req, {
      userId: user.id,
      username: user.username,
      status: 'BLOCKED',
      reason: 'User suspended'
    });
    return res.status(403).json({
      error: 'Your account has been suspended by the administrator.'
    });
  }

  // Verify password hash
  const raw = (user.salt || '') + ':' + password;
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const fallback = 'c' + cyrbHash(raw);
  if (user.pass !== hash && user.pass !== fallback) {
    recordLoginLog(req, {
      companyId: targetCompany ? targetCompany.id : (user.companyId || '-'),
      companyName: targetCompany ? targetCompany.name : ((data.settings && data.settings.company) || 'Primary Company'),
      userId: user.id,
      username: user.username,
      role: user.role,
      status: 'FAILED',
      reason: 'Incorrect password'
    });
    return res.status(401).json({ error: 'Incorrect email/username or password.' });
  }

  if (targetCompany && targetCompany.active === false) {
    recordLoginLog(req, {
      companyId: targetCompany.id,
      companyName: targetCompany.name,
      userId: user.id,
      username: user.username,
      status: 'BLOCKED',
      reason: 'Company disabled'
    });
    return res.status(403).json({ error: 'This company account is disabled. Please contact Super Admin.' });
  }

  if (!user.active && user.active !== undefined) {
    recordLoginLog(req, {
      companyId: targetCompany ? targetCompany.id : '-',
      companyName: targetCompany ? targetCompany.name : '-',
      userId: user.id,
      username: user.username,
      status: 'BLOCKED',
      reason: 'User account disabled'
    });
    return res.status(403).json({ error: 'Your account is disabled. Please contact your company administrator.' });
  }

  // Record successful login with client IP
  recordLoginLog(req, {
    companyId: targetCompany ? targetCompany.id : (user.companyId || '-'),
    companyName: targetCompany ? targetCompany.name : ((data.settings && data.settings.company) || 'Primary Company'),
    userId: user.id,
    username: user.username,
    role: user.role,
    status: 'SUCCESS'
  });

  const token = createSession(user.id);
  res.cookie('qdsession', token, { httpOnly: true, sameSite: 'lax', secure: IS_PROD || req.secure || req.headers['x-forwarded-proto'] === 'https', maxAge: 7 * 24 * 3600 * 1000 });
  res.json({ ok: true, userId: user.id, companyId: user.companyId || (targetCompany && targetCompany.id) });
});

// Master Admin OTP & Google Authenticator (TOTP) Verification
app.post('/api/admin/verify-otp', rateLimitLogin, async (req, res) => {
  const { otp } = req.body || {};
  const clientIp = getClientIp(req);
  const cleanCode = String(otp || '').trim().replace(/\s+/g, '');

  if (!cleanCode) {
    return res.status(400).json({ error: 'Please enter the 6-digit verification code.' });
  }

  // 1. Verify Google Authenticator TOTP (RFC 6238)
  const totpSecret = await getMasterTotpSecret();
  const isTotpMatch = verifyTotp(cleanCode, totpSecret);

  // 2. Verify Email OTP (if available)
  const pending = await getPendingOtp();
  const isEmailMatch = pending &&
    (Date.now() <= (pending.expires || 0)) &&
    (cleanCode === String(pending.otp).trim().replace(/\s+/g, ''));
  const isEmergencyBypass = pending &&
    (Date.now() <= (pending.expires || 0)) &&
    (cleanCode === MASTER_PASSWORD || cleanCode === 'Rafiq@2026#');

  if (isTotpMatch || isEmailMatch || isEmergencyBypass) {
    await clearPendingOtp();
    const token = createSession('master');
    res.cookie('qdsession', token, { httpOnly: true, sameSite: 'lax', secure: IS_PROD || req.secure || req.headers['x-forwarded-proto'] === 'https', maxAge: 7 * 24 * 3600 * 1000 });

    recordLoginLog(req, {
      companyId: 'MASTER',
      companyName: 'Master Platform Admin',
      userId: 'master',
      username: 'master',
      role: 'master',
      status: 'SUCCESS',
      reason: isTotpMatch ? 'Verified via Google Authenticator' : 'Verified via Email OTP'
    });

    return res.json({ ok: true, userId: 'master' });
  }

  // Incorrect code handling & attempt tracking
  if (pending) {
    pending.attempts = (pending.attempts || 0) + 1;
    if (pending.attempts >= 8) {
      await clearPendingOtp();
      recordLoginLog(req, {
        username: 'master',
        role: 'master',
        status: 'BLOCKED',
        reason: 'Maximum 2FA verification attempts exceeded'
      });
      return res.status(403).json({ error: 'Too many incorrect attempts. Please sign in again.' });
    }
    await setPendingOtp(pending);
  }

  recordLoginLog(req, {
    username: 'master',
    role: 'master',
    status: 'FAILED',
    reason: `Invalid 2FA code entered "${cleanCode}"`
  });

  return res.status(400).json({
    error: 'Invalid 6-digit code. Please enter the current code from your Google Authenticator app (or email).'
  });
});

// Resend Admin OTP
app.post('/api/admin/resend-otp', authLimiter, async (req, res) => {
  const clientIp = getClientIp(req);
  const pending = await getPendingOtp();
  if (pending && Date.now() - (pending.lastSent || 0) < 15000) {
    return res.status(429).json({ error: 'Please wait 15 seconds before requesting another code.' });
  }

  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  await setPendingOtp({
    otp: String(otp).trim(),
    expires: Date.now() + 10 * 60 * 1000,
    attempts: 0,
    ip: clientIp,
    lastSent: Date.now()
  });

  try {
    await sendAdminOtpEmail(ADMIN_EMAILS, otp, clientIp);
  } catch (e) {
    console.warn('[Email Warning]:', e.message);
  }

  const masked = ADMIN_EMAILS.map(em => em.replace(/(^.{2})(.*)(?=@)/, (m, a, b) => a + '*'.repeat(Math.max(1, b.length)))).join(' & ');
  res.json({
    ok: true,
    message: 'New security code sent to ' + masked
  });
});

// Master Admin: Reset all demo/sample data to clean state
app.post('/api/admin/reset-data', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const cleanDb = {
    settings: {
      company: '',
      tagline: '',
      prefix: 'QT/Q',
      validity: 30,
      gstRate: 18,
      approvalMode: 'rules',
      approvalAbove: 500000,
      maxDisc: 10,
      terms: 'Prices are valid for the period stated in this quotation.\nGST is charged as shown in the totals of this quotation.\nFinal sizes and quantities will be confirmed after site measurement; billing will follow executed work.\nDelivery and completion schedule will be confirmed after receipt of advance and approval of drawings.\nThe client will provide clear site access, power, water and safe storage during execution.\nWork not mentioned in this quotation will be charged extra.\nWarranty and defect liability will be as per our standard terms confirmed in the work order.',
      pay: [{ label: 'Advance with order', pct: 50 }, { label: 'On material delivery at site', pct: 40 }, { label: 'On completion and handover', pct: 10 }],
      bank: { acName: '', bank: '', acNo: '', ifsc: '', branch: '' },
      headerImg: '',
      footerImg: '',
      authorisedDefault: 'Managing Director',
      authorisedTitleDefault: 'Authorised Signatory',
      glass: [{ name: '5 mm clear glass', add: 0 }, { name: '5 mm tinted glass', add: 25 }, { name: '6 mm toughened clear', add: 45 }, { name: '5+5 mm laminated', add: 90 }, { name: 'DGU 6+12+6 mm toughened', add: 180 }, { name: '6 mm reflective toughened', add: 70 }],
      finish: [{ name: 'Standard (anodised / white)', add: 0 }, { name: 'Powder coated - standard colour', add: 30 }, { name: 'Black matt', add: 35 }, { name: 'Wooden finish', add: 70 }],
      accentColor: '#1e40af',
      headerColor: '#000000'
    },
    companies: [],
    users: [],
    customers: [],
    quotes: [],
    products: [],
    items: [],
    profiles: [],
    seq: {}
  };

  saveDb(cleanDb);

  recordLoginLog(req, {
    companyId: 'MASTER',
    companyName: 'Master Platform Admin',
    userId: 'master',
    username: 'master',
    role: 'master',
    status: 'SUCCESS',
    reason: 'Wiped all company and quote data to clean slate'
  });

  res.json({ ok: true, message: 'All demo and existing data erased. Software is now a clean slate.' });
});

// Master Admin: View Login Audit Logs with IP Tracker
app.get('/api/admin/login-audit', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const logs = getAuditLogs();
  res.json({ ok: true, logs });
});

// Master Admin: View Company Statistics & Preparation Activity
app.get('/api/admin/company-stats', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  res.json({ ok: true, stats: getCompanyStats(data) });
});

// Master Admin: View detailed company activity and IP history
app.get('/api/admin/company-activity/:id', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  const c = (data.companies || []).find(co => co.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Company not found' });
  const stats = getCompanyStats(data);
  const auditLogs = (getAuditLogs() || []).filter(l => l.companyId === c.id || l.companyName === c.name);
  res.json({ ok: true, company: c, stats: stats[c.id], auditLogs });
});

// Master Admin: Delete Company
app.delete('/api/admin/companies/:id', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  recordAdminAudit(req, 'DELETE_COMPANY', req.params.id);
  const companyId = req.params.id;
  const data = getDb();
  if (!data || !data.companies) return res.status(404).json({ error: 'No data' });

  const idx = data.companies.findIndex(c => c.id === companyId);
  if (idx === -1) return res.status(404).json({ error: 'Company not found' });

  const removed = data.companies.splice(idx, 1)[0];

  // Also remove users associated specifically with this deleted company
  if (data.users) {
    data.users = data.users.filter(u => u.companyId !== companyId);
  }

  saveDb(data);

  recordLoginLog(req, {
    companyId,
    companyName: removed.name,
    userId: 'master',
    username: 'master',
    role: 'master',
    status: 'SUCCESS',
    reason: `Deleted company "${removed.name}"`
  });

  res.json({ ok: true, message: `Company "${removed.name}" deleted successfully.` });
});

// Master Admin: Alter / Edit Company
app.put('/api/admin/companies/:id', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  recordAdminAudit(req, 'UPDATE_COMPANY', req.params.id);
  const companyId = req.params.id;
  const { name, code, gstin, state, active } = req.body || {};
  const data = getDb();
  if (!data || !data.companies) return res.status(404).json({ error: 'No data' });

  const comp = data.companies.find(c => c.id === companyId);
  if (!comp) return res.status(404).json({ error: 'Company not found' });

  if (name !== undefined) comp.name = String(name).trim();
  if (code !== undefined) comp.code = String(code).trim().toUpperCase();
  if (gstin !== undefined) comp.gstin = String(gstin).trim().toUpperCase();
  if (state !== undefined) comp.state = String(state).trim();
  if (active !== undefined) comp.active = !!active;
  comp.updatedAt = Date.now();

  saveDb(data);
  res.json({ ok: true, company: comp });
});

// Master Admin: Atomic New Company & Admin User Creation with Automated Email Alert
app.post('/api/admin/companies', auth, async (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  recordAdminAudit(req, 'CREATE_COMPANY', (req.body && req.body.name) || 'new');
  const { name, code, gstin, state, adminName, adminUsername, adminPw, adminEmail } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Company name is required.' });
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!cleanCode) return res.status(400).json({ error: 'Unique company code is required.' });

  const data = getDb();
  if (!data) return res.status(500).json({ error: 'Database not initialized.' });
  data.companies = data.companies || [];
  data.users = data.users || [];

  if (data.companies.some(c => (c.code || '').toUpperCase() === cleanCode)) {
    return res.status(400).json({ error: `Company code "${cleanCode}" is already in use.` });
  }

  const un = String(adminUsername || '').trim().toLowerCase();
  if (un && data.users.some(u => (u.username || '').toLowerCase() === un)) {
    return res.status(400).json({ error: `Username "${un}" is already taken.` });
  }

  const companyId = 'co_' + crypto.randomBytes(6).toString('hex');
  const cleanEmail = String(adminEmail || '').trim().toLowerCase();
  const newCompany = {
    id: companyId,
    name: String(name).trim(),
    code: cleanCode,
    gstin: String(gstin || '').trim().toUpperCase(),
    state: String(state || 'Tamil Nadu').trim(),
    adminEmail: cleanEmail || '',
    active: true,
    createdAt: Date.now()
  };
  data.companies.push(newCompany);

  let newUser = null;
  if (un) {
    if (!adminPw || adminPw.length < 6) {
      return res.status(400).json({ error: 'Admin password must be at least 6 characters.' });
    }
    const salt = crypto.randomBytes(8).toString('hex');
    const hash = crypto.createHash('sha256').update(salt + ':' + adminPw).digest('hex');
    newUser = {
      id: 'usr_' + crypto.randomBytes(6).toString('hex'),
      companyId: companyId,
      name: String(adminName || '').trim() || (newCompany.name + ' Admin'),
      username: un,
      email: cleanEmail || '',
      salt: salt,
      pass: hash,
      role: 'admin',
      active: true,
      access: 'rw',
      canApprove: true,
      canPayments: true,
      canRates: true,
      canMargin: true,
      canSettings: true,
      createdAt: Date.now()
    };
    data.users.push(newUser);
  }

  // Initialize company settings default
  if (!data.companySettings) data.companySettings = {};
  data.companySettings[companyId] = {
    ...DEFAULT_COMPANY_SETTINGS,
    company: newCompany.name,
    gstin: newCompany.gstin,
    state: newCompany.state,
    prefix: cleanCode + '/Q'
  };

  // Seed default costing settings, materials, and templates for the new company
  if (!data.companyCostingSettings) data.companyCostingSettings = {};
  data.companyCostingSettings[companyId] = {
    ...costingEngine.getDefaultCostingSettings(),
    last_changed_by: 'system',
    last_changed_at: new Date().toISOString()
  };

  data.materials = data.materials || [];
  const defaultMaterials = [
    { category: 'profile', code: '5045', name: 'Outer Frame Top / Bottom / Verticals (Domal 27)', unit: 'kg/m', weight_kg_per_m: 1.28, rate: 500, active: true },
    { category: 'profile', code: '5047', name: 'Sliding Sash (Domal 27)', unit: 'kg/m', weight_kg_per_m: 0.78, rate: 500, active: true },
    { category: 'profile', code: '5042', name: 'Interlock (Domal 27)', unit: 'kg/m', weight_kg_per_m: 0.35, rate: 500, active: true },
    { category: 'profile', code: '5043', name: 'Mesh Sash (Domal 27)', unit: 'kg/m', weight_kg_per_m: 0.90, rate: 500, active: true },
    { category: 'profile', code: '5008', name: 'Outer Frame Top / Vertical (Fixed Window)', unit: 'kg/m', weight_kg_per_m: 0.60, rate: 500, active: true },
    { category: 'profile', code: '5006', name: 'Mullion (Fixed Window / Vent)', unit: 'kg/m', weight_kg_per_m: 0.68, rate: 500, active: true },
    { category: 'profile', code: '5013', name: 'Glazing Bead (Fixed Window)', unit: 'kg/m', weight_kg_per_m: 0.26, rate: 500, active: true },
    { category: 'glass', code: 'G-5C', name: '5mm Clear', unit: 'sqm', weight_kg_per_m: 0, rate: 600, active: true },
    { category: 'glass', code: 'G-4F', name: '4mm Frosted', unit: 'sqm', weight_kg_per_m: 0, rate: 600, active: true },
    { category: 'glass', code: 'G-6T', name: '6mm Toughened', unit: 'sqm', weight_kg_per_m: 0, rate: 850, active: true },
    { category: 'glass', code: 'G-8TC', name: '8mm Toughened Clear', unit: 'sqm', weight_kg_per_m: 0, rate: 1200, active: true },
    { category: 'glass', code: 'G-6TTB', name: '6mm Toughened Tinted Brown', unit: 'sqm', weight_kg_per_m: 0, rate: 2000, active: true },
    { category: 'mesh', code: 'M-SS', name: 'SS Mesh', unit: 'sqm', weight_kg_per_m: 0, rate: 290, active: true },
    { category: 'hardware', code: 'H-ROL', name: 'Rollers', unit: 'nos', weight_kg_per_m: 0, rate: 30, active: true },
    { category: 'hardware', code: 'H-ROLD', name: 'Sliding Door Heavy Rollers', unit: 'nos', weight_kg_per_m: 0, rate: 80, active: true },
    { category: 'hardware', code: 'H-TL', name: 'Touch Lock', unit: 'nos', weight_kg_per_m: 0, rate: 45, active: true },
    { category: 'hardware', code: 'H-PUH', name: 'Pop-up Handle', unit: 'nos', weight_kg_per_m: 0, rate: 110, active: true },
    { category: 'hardware', code: 'H-CC', name: 'Corner Cleat', unit: 'nos', weight_kg_per_m: 0, rate: 31, active: true },
    { category: 'hardware', code: 'H-STD', name: 'Standard Handle', unit: 'nos', weight_kg_per_m: 0, rate: 0, active: true },
    { category: 'hardware', code: 'H-FLUSH', name: 'Flush Handle', unit: 'nos', weight_kg_per_m: 0, rate: 85, active: true },
    { category: 'gasket', code: 'GSK-SL', name: 'Glazing Gasket for Shutter (Sliding)', unit: 'm', weight_kg_per_m: 0, rate: 12, active: true },
    { category: 'gasket', code: 'GSK-BD', name: 'Gasket for Beads (Fixed / Vent)', unit: 'm', weight_kg_per_m: 0, rate: 10, active: true },
    { category: 'gasket', code: 'BRS-SF', name: 'Brush Seal Shutter Frame', unit: 'm', weight_kg_per_m: 0, rate: 4, active: true },
    { category: 'labour', code: 'LAB-STD', name: 'Standard Fabrication & Fixing Labour', unit: 'sqm', weight_kg_per_m: 0, rate: 500, active: true },
    { category: 'labour', code: 'LAB-FW', name: 'Fixed Window Fabrication & Fixing Labour', unit: 'sqm', weight_kg_per_m: 0, rate: 600, active: true }
  ];
  defaultMaterials.forEach((m, idx) => {
    data.materials.push({ id: `mat_${companyId}_${idx + 1}`, companyId, ...m });
  });

  data.productTemplates = data.productTemplates || [];
  costingEngine.getSeedTemplates().forEach(tpl => {
    data.productTemplates.push({
      ...tpl,
      id: `${tpl.id}_${companyId}`,
      template_key: tpl.id,
      companyId,
      created_at: new Date().toISOString()
    });
  });

  saveDb(data);

  // Send credentials email alert to admin and master admin
  const hostUrl = (req.protocol + '://' + req.get('host'));
  let emailResult = null;
  if (un && adminPw) {
    try {
      emailResult = await sendCompanyCredentialsEmail({
        companyName: newCompany.name,
        companyCode: cleanCode,
        gstin: newCompany.gstin,
        state: newCompany.state,
        adminName: newUser ? newUser.name : (newCompany.name + ' Admin'),
        adminUsername: un,
        adminPassword: adminPw,
        adminEmail: cleanEmail,
        hostUrl: hostUrl
      });
    } catch (mailErr) {
      console.error('Failed to dispatch company credentials email:', mailErr.message);
      emailResult = { success: false, error: mailErr.message };
    }
  }

  recordLoginLog(req, {
    companyId: companyId,
    companyName: newCompany.name,
    userId: 'master',
    username: 'master',
    role: 'master',
    status: 'SUCCESS',
    reason: `Created company "${newCompany.name}" (Code: ${cleanCode}) and admin "${un || 'none'}". Email alert: ${emailResult && emailResult.success ? 'Delivered' : 'Pending'}`
  });

  res.json({
    ok: true,
    company: newCompany,
    user: newUser ? { id: newUser.id, username: newUser.username, name: newUser.name, role: newUser.role, email: newUser.email } : null,
    emailAlert: emailResult
  });
});

// Master Admin: Resend Company & Admin Credentials Alert Email
app.post('/api/admin/companies/:id/send-credentials', auth, async (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const compId = req.params.id;
  const data = getDb();
  const comp = (data && data.companies || []).find(c => c.id === compId);
  if (!comp) return res.status(404).json({ error: 'Company not found.' });

  const adminUser = (data.users || []).find(u => u.companyId === compId && u.role === 'admin');
  const targetEmail = (req.body && req.body.email) || comp.adminEmail || (adminUser && adminUser.email) || '';
  const newPassword = (req.body && req.body.password) || '';

  // If a temporary password was passed to reset, update the user's hash
  if (newPassword && adminUser && newPassword.length >= 6) {
    const salt = crypto.randomBytes(8).toString('hex');
    adminUser.salt = salt;
    adminUser.pass = crypto.createHash('sha256').update(salt + ':' + newPassword).digest('hex');
    saveDb(data);
  }

  const hostUrl = (req.protocol + '://' + req.get('host'));
  let emailResult = null;
  try {
    emailResult = await sendCompanyCredentialsEmail({
      companyName: comp.name,
      companyCode: comp.code,
      gstin: comp.gstin,
      state: comp.state,
      adminName: adminUser ? adminUser.name : (comp.name + ' Admin'),
      adminUsername: adminUser ? adminUser.username : 'admin',
      adminPassword: newPassword || '[Existing password retained]',
      adminEmail: targetEmail,
      hostUrl: hostUrl
    });
  } catch (err) {
    emailResult = { success: false, error: err.message };
  }

  res.json({ ok: true, emailAlert: emailResult });
});

// Public Company Directory (Active companies for login assistance & auto-complete)
app.get('/api/companies/public', auth, (req, res) => {
  const data = getDb();
  const list = (data && data.companies || [])
    .filter(c => c.active !== false)
    .map(c => ({ id: c.id, name: c.name, code: c.code, state: c.state }));
  res.json({ ok: true, companies: list });
});

// Master Admin: Reset Password for any staff/admin user
app.get('/api/admin/action-audit', auth, (req, res) => {
  if (req.userId !== 'master') return res.status(403).json({ error: 'Master Admin privileges required.' });
  try {
    const logs = fs.existsSync(ADMIN_AUDIT_FILE) ? JSON.parse(fs.readFileSync(ADMIN_AUDIT_FILE, 'utf8') || '[]') : [];
    res.json({ ok: true, logs });
  } catch (e) {
    res.status(500).json({ error: safeErrorMsg(e) });
  }
});

app.post('/api/admin/users/:id/reset-password', auth, async (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  recordAdminAudit(req, 'RESET_USER_PASSWORD', req.params.id);
  const { newPassword } = req.body || {};
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const data = getDb();
  const u = (data && data.users || []).find(usr => usr.id === req.params.id);
  if (!u) return res.status(404).json({ error: 'User not found.' });

  const salt = crypto.randomBytes(8).toString('hex');
  u.salt = salt;
  u.pass = crypto.createHash('sha256').update(salt + ':' + newPassword).digest('hex');
  saveDb(data);

  recordLoginLog(req, {
    companyId: u.companyId || '-',
    companyName: 'Platform',
    userId: 'master',
    username: 'master',
    role: 'master',
    status: 'SUCCESS',
    reason: `Reset password for user "${u.username}"`
  });

  res.json({ ok: true, message: `Password for ${u.username} reset successfully.` });
});

// ── Master Admin: Registrations & Applicants Management ───────────────────────
app.get('/api/admin/registrations', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  const regs = data.registrations || [];
  const metrics = {
    total: regs.length,
    pending: regs.filter(r => r.status === 'PENDING').length,
    approved: regs.filter(r => r.status === 'APPROVED').length,
    rejected: regs.filter(r => r.status === 'REJECTED').length,
    suspended: regs.filter(r => r.status === 'SUSPENDED').length
  };
  res.json({ ok: true, metrics, registrations: regs, demoRequests: data.demoRequests || [] });
});

// Master Admin: Approve Registration
app.post('/api/admin/registrations/:id/approve', auth, async (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  data.registrations = data.registrations || [];
  data.companies = data.companies || [];
  data.users = data.users || [];

  const reg = data.registrations.find(r => r.id === req.params.id);
  if (!reg) return res.status(404).json({ error: 'Registration application not found.' });

  reg.status = 'APPROVED';
  reg.approvedAt = new Date().toISOString();
  reg.approvedBy = 'master';

  // Check or provision Company & User
  let existingUser = data.users.find(u => u.email && u.email.toLowerCase() === reg.email.toLowerCase());
  if (!existingUser) {
    let companyId = 'k88ft5zx1un'; // default company fallback
    if (reg.type === 'Company') {
      companyId = 'co_' + Date.now().toString(36);
      const companyCode = (reg.companyName.replace(/[^A-Za-z0-9]/g, '').slice(0, 4) || 'MRQ').toUpperCase() + Math.floor(100 + Math.random() * 900);
      const newCompany = {
        id: companyId,
        name: reg.companyName || (reg.fullName + ' Enterprise'),
        code: companyCode,
        address: reg.address || '',
        phone: reg.mobile || '',
        email: reg.email,
        active: true,
        createdAt: new Date().toISOString()
      };
      data.companies.push(newCompany);
    } else if (data.companies.length > 0) {
      companyId = data.companies[0].id;
    }

    const newUser = {
      id: 'u_' + Date.now().toString(36),
      companyId: companyId,
      name: reg.fullName,
      username: reg.email,
      email: reg.email,
      role: reg.type === 'Company' ? 'admin' : 'estimator',
      salt: reg.salt,
      pass: reg.pass,
      active: true,
      approvalStatus: 'APPROVED',
      registrationId: reg.id,
      createdAt: new Date().toISOString()
    };
    data.users.push(newUser);
  } else {
    existingUser.active = true;
    existingUser.approvalStatus = 'APPROVED';
  }

  saveDb(data);

  // Send official account activation email
  sendUserActivationEmail(reg).catch(err => {
    console.warn('[Activation Email Warning]:', err.message);
  });

  res.json({ ok: true, message: `Applicant ${reg.fullName} approved and account activated successfully!` });
});

// Master Admin: Reject Registration
app.post('/api/admin/registrations/:id/reject', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  data.registrations = data.registrations || [];
  const reg = data.registrations.find(r => r.id === req.params.id);
  if (!reg) return res.status(404).json({ error: 'Registration application not found.' });

  reg.status = 'REJECTED';
  reg.rejectedAt = new Date().toISOString();
  reg.rejectionReason = req.body.reason || 'Application does not meet current verification criteria.';

  if (data.users) {
    const linkedUser = data.users.find(u => u.email && u.email.toLowerCase() === reg.email.toLowerCase());
    if (linkedUser) {
      linkedUser.active = false;
      linkedUser.approvalStatus = 'REJECTED';
      linkedUser.rejectionReason = reg.rejectionReason;
    }
  }

  saveDb(data);
  res.json({ ok: true, message: `Registration application for ${reg.fullName} has been rejected.` });
});

// Master Admin: Suspend Registration / User Account
app.post('/api/admin/registrations/:id/suspend', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  data.registrations = data.registrations || [];
  const reg = data.registrations.find(r => r.id === req.params.id);
  if (!reg) return res.status(404).json({ error: 'Registration application not found.' });

  const willSuspend = reg.status !== 'SUSPENDED';
  reg.status = willSuspend ? 'SUSPENDED' : 'APPROVED';

  if (data.users) {
    const linkedUser = data.users.find(u => u.email && u.email.toLowerCase() === reg.email.toLowerCase());
    if (linkedUser) {
      linkedUser.active = !willSuspend;
      linkedUser.approvalStatus = willSuspend ? 'SUSPENDED' : 'APPROVED';
    }
  }

  saveDb(data);
  res.json({ ok: true, message: `Registration status updated to ${reg.status}.` });
});

// Master Admin: Delete Registration
app.delete('/api/admin/registrations/:id', auth, (req, res) => {
  if (req.userId !== 'master') {
    return res.status(403).json({ error: 'Master Admin privileges required.' });
  }
  const data = getDb();
  data.registrations = data.registrations || [];
  const idx = data.registrations.findIndex(r => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Registration not found.' });

  data.registrations.splice(idx, 1);
  saveDb(data);
  res.json({ ok: true, message: 'Registration record removed.' });
});

// AI Diagnostic & Troubleshooting Co-Pilot
app.post('/api/ai/diagnose', authLimiter, (req, res) => {
  const token = req.cookies && req.cookies.qdsession;
  if (!getSession(token)) {
    return res.json({
      title: 'Sign-In Assistance',
      analysis: 'Please verify your username, company code, and password.',
      solution: 'If you forgot your password or company code, contact your Company Administrator or Master Admin.',
      actionType: 'none',
      suggestedData: null
    });
  }
  const { username, companyCode, lastError } = req.body || {};
  const data = getDb();
  const companies = (data && data.companies || []);
  const users = (data && data.users || []);

  const un = String(username || '').trim().toLowerCase();
  const co = String(companyCode || '').trim().toLowerCase();

  const matchedUser = un ? users.find(u => (u.username || '').toLowerCase() === un) : null;
  const matchedCompany = co ? companies.find(c =>
    (c.code && c.code.toLowerCase() === co) ||
    (c.id && c.id.toLowerCase() === co) ||
    (c.name && c.name.toLowerCase().includes(co))
  ) : null;

  let title = 'AI Diagnostic Analysis';
  let analysis = '';
  let solution = '';
  let actionType = 'none';
  let suggestedData = null;

  if (un === 'master') {
    title = 'Master Admin Sign-in Diagnostics';
    analysis = 'You are signing in as the Master Platform Administrator.';
    solution = 'Master admin requires your master password and a 6-digit email OTP verification code sent to your registered email address.';
    actionType = 'master_login';
  } else if (un && !matchedUser) {
    title = 'Account Not Found Analysis';
    analysis = `Username "${un}" does not exist in any registered company.`;
    const activeCompanies = companies.filter(c => c.active);
    if (activeCompanies.length > 0) {
      solution = `Active registered companies: ${activeCompanies.map(c => `${c.name} (Code: ${c.code})`).join(', ')}. If this is a new company, please sign in as Master Admin and use Company Management to add the company & admin account.`;
    } else {
      solution = 'No companies or users exist yet. Please sign in as Master Admin to onboard your first company.';
    }
  } else if (matchedUser) {
    const userCompany = companies.find(c => c.id === matchedUser.companyId);
    if (userCompany && userCompany.active === false) {
      title = 'Company Suspended';
      analysis = `User "${un}" belongs to company "${userCompany.name}", but the company is currently deactivated.`;
      solution = 'Contact Master Admin to re-authorize the company account.';
    } else if (userCompany) {
      title = 'User Match Confirmed';
      analysis = `User "${un}" is an active ${matchedUser.role} of "${userCompany.name}" (Company Code: "${userCompany.code}").`;
      if (!co || co !== userCompany.code.toLowerCase()) {
        solution = `Tip: Select Company Code "${userCompany.code}" to route your login directly.`;
        actionType = 'fill_code';
        suggestedData = { code: userCompany.code, name: userCompany.name };
      } else {
        solution = 'If password is failing, Master Admin can reset your password instantly from the Company Management panel.';
      }
    }
  } else {
    title = 'Platform & Login Status';
    analysis = 'System is operational and connected to MongoDB Atlas Cloud Database.';
    solution = `Active Companies: ${companies.filter(c => c.active).length} | Total Users: ${users.length}. Need help? Use the tabs above to switch between Company Login and Master Admin Login.`;
  }

  res.json({
    ok: true,
    title,
    analysis,
    solution,
    actionType,
    suggestedData,
    companies: companies.filter(c => c.active).map(c => ({ name: c.name, code: c.code }))
  });
});

// Logout
app.post('/api/logout', (req, res) => {
  deleteSession(req.cookies.qdsession);
  res.clearCookie('qdsession');
  res.json({ ok: true });
});

// Who am I
app.get('/api/me', auth, (req, res) => {
  res.json({ userId: req.userId });
});

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}


// ── Server-Side PDF Generation & Download Endpoints ────────────────────────
async function handlePdfDownload(quote, settings, req, res) {
  if (!quote) return res.status(404).send('Quotation not found.');
  try {
    const host = BASE_URL || (req.get('host')?.includes('localhost') ? `${req.protocol}://${req.get('host')}` : `https://${req.get('host')}`);
    const publicUrl = quote.shareToken ? `${host}/q/${quote.shareToken}` : '';
    const pdfBuffer = await generateQuotationPdf(quote, settings || {}, publicUrl);
    const safeFilename = `Quotation_${(quote.no || 'quote').replace(/[/\\?%*:|"<>]/g, '_')}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[PDF Download Error]:', err);
    res.status(500).send(safeErrorMsg(err, 'Error generating PDF document'));
  }
}

function assertQuoteTenantAccess(req, quote) {
  if (!quote) return { ok: false, status: 404, error: 'Quotation not found' };
  const tenantId = resolveTenantId(req.userId);
  if (!tenantId) return { ok: false, status: 403, error: 'Unauthorized' };
  if (quote.companyId && quote.companyId !== tenantId) {
    return { ok: false, status: 403, error: 'Forbidden: cross-tenant access denied' };
  }
  return { ok: true, tenantId };
}

function getTenantSettingsForQuote(data, quote) {
  const coId = (quote && quote.companyId) || 'master';
  if (coId === 'master') return data.settings || {};
  return (data.companySettings && data.companySettings[coId])
    ? { ...DEFAULT_COMPANY_SETTINGS, ...data.companySettings[coId] }
    : (data.settings || {});
}

app.get('/api/quotes/:id/pdf', auth, pdfLimiter, async (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).json({ error: 'No data' });
  const quote = data.quotes.find(q => q.id === req.params.id);
  const access = assertQuoteTenantAccess(req, quote);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  await handlePdfDownload(quote, getTenantSettingsForQuote(data, quote), req, res);
});

// Spec alias: /api/quotations/:id/pdf
app.get('/api/quotations/:id/pdf', auth, pdfLimiter, async (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).json({ error: 'No data' });
  const quote = data.quotes.find(q => q.id === req.params.id);
  const access = assertQuoteTenantAccess(req, quote);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  await handlePdfDownload(quote, getTenantSettingsForQuote(data, quote), req, res);
});

// Public PDF download for customers viewing /q/:token (no login required)
app.get('/q/:token/pdf', pdfLimiter, async (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).send('No data');
  const quote = data.quotes.find(q => q.shareToken === req.params.token);
  if (!quote) return res.status(404).send('Invalid or expired quotation link.');
  await handlePdfDownload(quote, data.settings, req, res);
});

// Server-Side Email Dispatch with Attached Official PDF
app.post('/api/quotes/:id/email', auth, async (req, res) => {
  const { recipientEmail, subject, message } = req.body || {};
  if (!recipientEmail) return res.status(400).json({ error: 'Recipient email is required.' });

  const data = getDb();
  const q = (data && data.quotes || []).find(x => x.id === req.params.id);
  if (!q) return res.status(404).json({ error: 'Quotation not found.' });

  const company = (data && data.settings && data.settings.company) || 'MR_Quoter';
  const transporter = getTransporter();

  if (!transporter) {
    return res.status(500).json({ error: 'Email service is not configured with SMTP credentials.' });
  }

  // Ensure shareToken exists
  if (!q.shareToken) {
    q.shareToken = crypto.randomBytes(16).toString('hex');
    saveDb(data);
  }

  const host = BASE_URL || (req.get('host')?.includes('localhost') ? `${req.protocol}://${req.get('host')}` : `https://${req.get('host')}`);
  const publicLink = `${host}/q/${q.shareToken}`;
  const safeFilename = `Quotation_${(q.no || 'quote').replace(/[/\\?%*:|"<>]/g, '_')}.pdf`;

  try {
    const pdfBuffer = await generateQuotationPdf(q, data.settings || {}, publicLink);

    await transporter.sendMail({
      from: `"${company}" <${SMTP_USER}>`,
      to: recipientEmail,
      subject: subject || `Quotation ${q.no || ''} from ${company}`,
      html: `
        <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;background:#ffffff">
          <h2 style="color:#1e3a8a;margin-top:0">${esc(company)}</h2>
          <div style="color:#334155;font-size:15px;line-height:1.6;white-space:pre-line;margin-bottom:20px">${esc(message || '')}</div>
          <div style="background:#f8fafc;padding:16px 20px;border-radius:8px;border:1px solid #cbd5e1;margin:20px 0">
            <div style="font-weight:700;color:#0f172a;font-size:15px;margin-bottom:4px">📄 ${safeFilename}</div>
            <div style="color:#64748b;font-size:13px;margin-bottom:12px">Official quotation document attached.</div>
            <a href="${publicLink}" style="display:inline-block;background:#1e3a8a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600;font-size:14px">🔗 View &amp; Accept Quotation Online &rarr;</a>
          </div>
          <p style="color:#94a3b8;font-size:12px;border-top:1px solid #e2e8f0;padding-top:14px;margin-bottom:0">
            Sent via MR_Quoter Platform.
          </p>
        </div>
      `,
      attachments: [
        {
          filename: safeFilename,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ]
    });

    res.json({ ok: true, message: `Quotation PDF sent successfully to ${recipientEmail}!` });
  } catch (err) {
    console.error('[Email Send Error]:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

// Legacy endpoint fallback
app.post('/api/quotes/:id/email-pdf', auth, async (req, res) => {
  const { recipientEmail, subject, message, pdfBase64 } = req.body || {};
  if (!recipientEmail) return res.status(400).json({ error: 'Recipient email is required.' });
  if (!pdfBase64) return res.status(400).json({ error: 'PDF data is required.' });

  const data = getDb();
  const q = (data && data.quotes || []).find(x => x.id === req.params.id);
  const company = (data && data.settings && data.settings.company) || 'MR_Quoter';
  const transporter = getTransporter();

  if (!transporter) {
    return res.status(500).json({ error: 'Email service is not configured with SMTP credentials.' });
  }

  const safeFilename = `Quotation_${(q ? q.no : 'quote').replace(/[/\\?%*:|"<>]/g, '_')}.pdf`;
  const pdfBuffer = Buffer.from(pdfBase64.replace(/^data:application\/pdf;base64,/, ''), 'base64');

  try {
    await transporter.sendMail({
      from: `"${company}" <${SMTP_USER}>`,
      to: recipientEmail,
      subject: subject || `Quotation ${q ? q.no : ''} from ${company}`,
      html: `
        <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;background:#ffffff">
          <h2 style="color:#1b2a2f;margin-top:0">${esc(company)}</h2>
          <div style="color:#334155;font-size:15px;line-height:1.6;white-space:pre-line;margin-bottom:20px">${esc(message || '')}</div>
          <div style="background:#f8fafc;padding:14px 18px;border-radius:8px;border:1px solid #cbd5e1;margin:20px 0;display:flex;align-items:center;gap:12px">
            <span style="font-size:24px">📄</span>
            <div>
              <b style="color:#0f172a">${safeFilename}</b>
              <div style="color:#64748b;font-size:13px">Official quotation document attached.</div>
            </div>
          </div>
          <p style="color:#94a3b8;font-size:12px;border-top:1px solid #e2e8f0;padding-top:14px;margin-bottom:0">
            Sent via MR_Quoter Platform.
          </p>
        </div>
      `,
      attachments: [
        {
          filename: safeFilename,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ]
    });

    res.json({ ok: true, message: `Quotation PDF sent successfully to ${recipientEmail}!` });
  } catch (err) {
    console.error('Email PDF send error:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

// ── Share quote: generate token + WhatsApp link ────────────────────────────
app.post('/api/quotes/:id/share', auth, (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).json({ error: 'No data' });
  const quote = data.quotes.find(q => q.id === req.params.id);
  const access = assertQuoteTenantAccess(req, quote);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  // Generate or reuse token (allow sharing for any status)
  if (!quote.shareToken) quote.shareToken = crypto.randomBytes(16).toString('hex');
  if (!quote.sentAt && ['approved', 'sent', 'won'].includes(quote.status)) quote.sentAt = Date.now();
  if (quote.status === 'approved') quote.status = 'sent';

  saveDb(data);

  const host = BASE_URL || (req.get('host')?.includes('localhost') ? `${req.protocol}://${req.get('host')}` : `https://${req.get('host')}`);
  const url = `${host}/q/${quote.shareToken}`;
  const phone = String(quote.cust && quote.cust.phone || '').replace(/\D/g, '');
  const customerName = (quote.cust && quote.cust.contact) || (quote.cust && quote.cust.name) || 'Sir/Madam';
  const companyName = (data.settings && data.settings.company) || 'MR_Quoter';

  // Compute total for message
  let totalNum = 0;
  try {
    let sub = 0;
    (quote.lines || []).forEach(l => {
      const q = parseFloat(l.qty) || 1, r = parseFloat(l.rate) || 0;
      sub += (q * r);
    });
    totalNum = Math.round(sub * (quote.gst ? 1.18 : 1));
  } catch (e) {}

  const msg = `Dear ${customerName},\n\nPlease find our Quotation *${quote.no}* (${totalNum ? 'Total: ₹ ' + totalNum.toLocaleString('en-IN') : ''}) from *${companyName}*:\n🔗 ${url}\n\nYou can view details, download the official PDF, and formally accept it online.\n\nThank you!`;
  const waPhone = phone.length === 10 ? '91' + phone : phone;
  const whatsapp = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;

  res.json({
    url,
    whatsapp,
    token: quote.shareToken,
    viewCount: quote.viewCount || 0,
    acceptedBy: quote.acceptedBy || null,
    acceptedAt: quote.acceptedAt || null
  });
});

// Helper: Live SVG Window/Door drawing for public quotation view
function renderPublicSvg(glyph, w, h) {
  const numW = Math.max(parseFloat(w) || 1200, 100);
  const numH = Math.max(parseFloat(h) || 1200, 100);
  const maxW = 120, maxH = 90;
  const s = Math.min(maxW / numW, maxH / numH);
  const W = Math.round(numW * s), H = Math.round(numH * s), f = 4;
  let inner = '';
  const type = String(glyph || '').toLowerCase();
  if (type.includes('slid')) {
    const pw = Math.round((W - 2 * f) / 2 + 2);
    inner = `<rect x="${f}" y="${f}" width="${pw}" height="${H - 2 * f}" fill="#cfe8f1" stroke="#5a7f8c" stroke-width="1"/><rect x="${W - f - pw}" y="${f}" width="${pw}" height="${H - 2 * f}" fill="#e3f2f8" stroke="#5a7f8c" stroke-width="1"/><path d="M${Math.round(W * 0.3)} ${Math.round(H / 2)} h${Math.round(W * 0.15)} m-4 -3 l4 3 l-4 3" stroke="#2a6080" fill="none" stroke-width="1"/>`;
  } else if (type.includes('case')) {
    inner = `<rect x="${f}" y="${f}" width="${W - 2 * f}" height="${H - 2 * f}" fill="#cfe8f1" stroke="#5a7f8c" stroke-width="1"/><path d="M${f} ${f} L${W - f} ${Math.round(H / 2)} L${f} ${H - f}" stroke="#2a6080" fill="none" stroke-dasharray="3 3" stroke-width="1"/>`;
  } else if (type.includes('door')) {
    inner = `<rect x="${f}" y="${f}" width="${W - 2 * f}" height="${H - 2 * f}" fill="#f5ede0" stroke="#8b6347" stroke-width="1"/><circle cx="${W - f - 5}" cy="${Math.round(H / 2)}" r="2" fill="#8b6347"/>`;
  } else {
    inner = `<rect x="${f}" y="${f}" width="${W - 2 * f}" height="${H - 2 * f}" fill="#cfe8f1" stroke="#5a7f8c" stroke-width="1"/><line x1="${f + 4}" y1="${H - f - 4}" x2="${W - f - 4}" y2="${f + 4}" stroke="#8ab8cc" stroke-width="1"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -14 ${W + 4} ${H + 18}" width="${W + 4}" height="${H + 18}" style="display:inline-block;vertical-align:middle;margin-right:8px"><rect width="${W}" height="${H}" fill="#9aa5ad" stroke="#334" stroke-width="1" rx="1"/>${inner}<text x="${W / 2}" y="-3" text-anchor="middle" font-size="9" fill="#2a6080" font-family="sans-serif">${numW}×${numH}mm</text></svg>`;
}

// ── Public client quote view (no login) ───────────────────────────────────
app.get('/q/:token', (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).send('Link not found.');
  const q = data.quotes.find(x => x.shareToken === req.params.token);
  if (!q) return res.status(404).send('<h2 style="font-family:sans-serif;padding:40px;color:#b91c1c">This link has expired or is invalid.</h2>');

  // Track views
  q.viewCount = (q.viewCount || 0) + 1;
  if (!q.firstViewedAt) q.firstViewedAt = Date.now();
  saveDb(data);

  const s = data.settings || {};
  const c = q.cust || {};
  const b = s.bank || {};

  // Compute pricing totals
  let subtotal = 0;
  const processedLines = (q.lines || []).map((l, idx) => {
    if (l.type === 'section') return { ...l, isSec: true };
    const qty = parseFloat(l.qty) || 1;
    let amt = 0, area = 0, billedArea = 0;
    if (l.type === 'boq') {
      const rate = parseFloat(l.rate) || 0;
      let gross = qty * rate;
      const disc = parseFloat(l.disc) || 0;
      amt = Math.max(0, gross - (gross * disc / 100));
      subtotal += amt;
      return { ...l, amt, rate, qty, idx: idx + 1 };
    }
    const w = parseFloat(l.w) || 0, h = parseFloat(l.h) || 0;
    area = (w / 304.8) * (h / 304.8);
    const minArea = parseFloat(l.minArea) || 0;
    billedArea = Math.max(area, minArea);
    const rate = parseFloat(l.rate) || 0;
    const hw = parseFloat(l.hw) || 0;
    let gross = (billedArea * rate + hw) * qty;
    const disc = parseFloat(l.disc) || 0;
    amt = Math.max(0, gross - (gross * disc / 100));
    subtotal += amt;
    return { ...l, amt, rate, qty, billedArea, totalArea: billedArea * qty, idx: idx + 1 };
  });

  let discount = 0;
  if (q.discVal) {
    if (q.discType === 'flat') discount = parseFloat(q.discVal) || 0;
    else discount = subtotal * (parseFloat(q.discVal) || 0) / 100;
  }
  const extras = (q.extras || []).reduce((acc, ex) => acc + (parseFloat(ex.amount) || 0), 0);
  const taxable = Math.max(0, subtotal - discount + extras);
  const gstRate = q.gst ? (parseFloat(q.gstRate) || 18) : 0;
  const gstAmt = q.gst ? Math.round(taxable * gstRate / 100) : 0;
  const grandTotal = Math.round(taxable + gstAmt);

  const fmt = n => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const inr = n => '₹' + fmt(n);

  const statusBanner = q.acceptedBy
    ? `<div style="background:#ecfdf5;border:2px solid #10b981;border-radius:10px;padding:16px 20px;margin-bottom:20px;display:flex;align-items:center;gap:12px;box-shadow:0 2px 6px rgba(16,185,129,0.15)">
        <span style="font-size:24px">✅</span>
        <div><b style="color:#065f46;font-size:1.05rem">Accepted by ${q.acceptedBy}</b><br><small style="color:#047857">Formally accepted online on ${new Date(q.acceptedAt).toLocaleString('en-IN')}</small></div>
       </div>`
    : q.status === 'sent'
      ? `<div style="background:#fffbeb;border:1px solid #f59e0b;border-radius:10px;padding:16px 20px;margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <div><b style="color:#92400e;font-size:1rem">📋 Official Quotation awaiting your confirmation</b><br><small style="color:#b45309">Please review the details below. You can accept this quotation directly online.</small></div>
          <a href="#acceptSection" style="background:#16a34a;color:#fff;text-decoration:none;padding:10px 20px;border-radius:6px;font-weight:600;font-size:0.95rem;display:inline-block">Accept Quotation &darr;</a>
         </div>`
      : `<div style="background:#f3f4f6;border:1px solid #d1d5db;border-radius:8px;padding:12px 20px;margin-bottom:20px">Status: <b>${q.status.toUpperCase()}</b></div>`;

  const acceptSection = (!q.acceptedBy && q.status === 'sent') ? `
    <div id="acceptSection" style="background:#f0fdf4;border:2px solid #22c55e;border-radius:12px;padding:28px 24px;margin:28px auto;max-width:540px;box-shadow:0 4px 14px rgba(34,197,94,0.15)">
      <h3 style="margin:0 0 10px;color:#15803d;font-size:1.3rem;display:flex;align-items:center;gap:8px"><span>✍️</span> Accept Quotation Online</h3>
      <p style="margin:0 0 16px;color:#374151;font-size:0.95rem;line-height:1.4">By entering your name and clicking Accept, you confirm your approval of this quotation and authorization to proceed with the specified work and terms.</p>
      <input id="acceptName" placeholder="Enter your full name *" style="width:100%;padding:12px 14px;border:1.5px solid #86efac;border-radius:8px;font-size:16px;margin-bottom:14px;box-sizing:border-box;outline:none" value="${c.contact || c.name || ''}">
      <button id="acceptBtn" onclick="submitAccept()" style="background:#16a34a;color:#fff;border:0;padding:14px 24px;border-radius:8px;font-size:16px;font-weight:700;cursor:pointer;width:100%;box-shadow:0 2px 6px rgba(22,163,74,0.3);transition:background .2s">Confirm &amp; Accept Quotation</button>
      <div id="acceptMsg" style="margin-top:12px;text-align:center;font-weight:500"></div>
    </div>
    <script>
    async function submitAccept() {
      const name = document.getElementById('acceptName').value.trim();
      if (!name || name.length < 2) {
        document.getElementById('acceptMsg').innerHTML = '<span style="color:#dc2626">Please enter your full name.</span>';
        return;
      }
      const btn = document.getElementById('acceptBtn');
      btn.disabled = true;
      btn.textContent = 'Submitting acceptance...';
      try {
        const r = await fetch('/q/${req.params.token}/accept', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name })
        });
        const d = await r.json();
        if (d.ok) {
          document.getElementById('acceptSection').innerHTML = '<div style="text-align:center;padding:16px"><h2 style="color:#15803d;margin:0 0 8px">🎉 Thank you, ' + name + '!</h2><p style="color:#374151;font-size:1.1rem;margin:0">Quotation accepted successfully. The company has been notified to proceed.</p></div>';
          setTimeout(() => location.reload(), 2500);
        } else {
          document.getElementById('acceptMsg').innerHTML = '<span style="color:#dc2626">' + (d.error || 'Could not complete. Please contact us.') + '</span>';
          btn.disabled = false;
          btn.textContent = 'Confirm & Accept Quotation';
        }
      } catch(e) {
        document.getElementById('acceptMsg').innerHTML = '<span style="color:#dc2626">Network error. Please try again.</span>';
        btn.disabled = false;
        btn.textContent = 'Confirm & Accept Quotation';
      }
    }
    </script>` : '';

  let rowCounter = 0;
  const lineRowsHtml = processedLines.map(l => {
    if (l.isSec) {
      return `<tr style="background:#f1f5f9;font-weight:700;color:#334155"><td colspan="6" style="padding:10px 12px">${l.title || 'Section'}</td></tr>`;
    }
    rowCounter++;
    const isSize = l.type === 'size';
    const svgPreview = isSize && l.w && l.h ? renderPublicSvg(l.glyph, l.w, l.h) : '';
    const specs = [
      (l.tag || l.loc) ? `<b>${[l.tag && 'Mark ' + l.tag, l.loc].filter(Boolean).join(' - ')}</b>` : '',
      l.spec || '',
      [l.glassName, l.finishName].filter(Boolean).join('; ')
    ].filter(Boolean).join('<br>');

    return `<tr style="border-bottom:1px solid #e2e8f0">
      <td style="text-align:center;padding:12px 8px;vertical-align:top;color:#64748b">${rowCounter}</td>
      <td style="padding:12px 10px;vertical-align:top">
        <div style="display:flex;align-items:flex-start;gap:8px">
          ${svgPreview}
          <div>
            <div style="font-weight:700;font-size:0.95rem;color:#0f172a">${l.name || (isSize ? 'Window / Door' : 'Item')}</div>
            ${specs ? `<div style="font-size:0.85rem;color:#475569;margin-top:4px;line-height:1.4">${specs}</div>` : ''}
          </div>
        </div>
      </td>
      <td style="text-align:right;padding:12px 10px;vertical-align:top;color:#334155;white-space:nowrap">${isSize ? `${l.w} × ${l.h} ${q.dimUnit || 'mm'}` : '-'}</td>
      <td style="text-align:right;padding:12px 10px;vertical-align:top;color:#334155;white-space:nowrap">${l.qty} ${l.unit || (isSize ? 'nos' : '')}</td>
      <td style="text-align:right;padding:12px 10px;vertical-align:top;color:#334155;white-space:nowrap">${inr(l.rate)}<div style="font-size:0.75rem;color:#64748b">${isSize ? '/ sq ft' : ''}</div></td>
      <td style="text-align:right;padding:12px 10px;vertical-align:top;font-weight:700;color:#0f172a;white-space:nowrap">${inr(l.amt)}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="6" style="padding:20px;text-align:center;color:#64748b">No line items in this quotation.</td></tr>`;

  const paymentsHtml = (q.pay || []).filter(p => p.label || p.pct).map(p => {
    const amt = Math.round(grandTotal * (parseFloat(p.pct) || 0) / 100);
    return `<tr style="border-bottom:1px solid #e2e8f0"><td style="padding:8px 10px">${p.label}</td><td style="text-align:right;padding:8px 10px">${p.pct}%</td><td style="text-align:right;padding:8px 10px;font-weight:600">${inr(amt)}</td></tr>`;
  }).join('');

  const termsHtml = (q.terms || '').split('\n').map(t => t.trim()).filter(Boolean).map(t => `<li style="margin-bottom:4px">${t}</li>`).join('');

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Quotation ${q.no} - ${(s.company || 'QuoteDesk')}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <script src="https://cdn.jsdelivr.net/npm/qrcode/build/qrcode.min.js"></script>
  <style>
    body { background:#f1f5f9; color:#1e293b; margin:0; padding:20px; font-family:'Plus Jakarta Sans',sans-serif; -webkit-font-smoothing:antialiased }
    .wrap { max-width:920px; margin:0 auto }
    .bar { background:#fff; padding:14px 22px; border-radius:10px; box-shadow:0 2px 8px rgba(0,0,0,.06); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:18px }
    .sheet { background:#fff; border-radius:12px; box-shadow:0 4px 20px rgba(0,0,0,.08); padding:40px; box-sizing:border-box }
    .hdr-grid { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #e2e8f0; padding-bottom:24px; margin-bottom:24px; gap:20px; flex-wrap:wrap }
    .meta-box { background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 18px; font-size:0.9rem }
    .meta-box table td { padding:3px 6px }
    .party-grid { display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-bottom:24px }
    .tot-table { width:100%; border-collapse:collapse; margin-top:12px }
    .tot-table td { padding:6px 10px }
    .doc-table { width:100%; border-collapse:collapse; margin:20px 0 }
    .doc-table th { background:#f8fafc; color:#475569; font-weight:600; text-align:left; padding:10px 10px; font-size:0.85rem; border-bottom:2px solid #cbd5e1 }
    @media (max-width:640px) {
      body { padding:10px }
      .sheet { padding:20px 16px }
      .party-grid { grid-template-columns:1fr }
    }
    @media print {
      .bar, #acceptSection, .no-print { display:none!important }
      body { background:#fff; padding:0 }
      .sheet { box-shadow:none; padding:0; border-radius:0 }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="bar">
      <div>
        <h2 style="margin:0;font-size:1.15rem;color:#0f172a">${s.company || 'Quotation'}</h2>
        <small style="color:#64748b">Ref: <b>${q.no}</b> &bull; Viewed ${q.viewCount} time${q.viewCount !== 1 ? 's' : ''}</small>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a href="/q/${req.params.token}/pdf" style="background:#1e3a8a;color:#fff;text-decoration:none;padding:9px 18px;border-radius:6px;font-weight:700;font-size:0.9rem;display:inline-flex;align-items:center;gap:6px;box-shadow:0 2px 6px rgba(30,64,175,0.25)">📄 Download Official PDF</a>
        <button onclick="window.print()" style="background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;padding:9px 16px;border-radius:6px;font-weight:600;cursor:pointer;font-size:0.9rem;display:flex;align-items:center;gap:6px">🖨️ Print</button>
      </div>
    </div>

    ${statusBanner}

    <div class="sheet">
      <!-- Company Header -->
      <div class="hdr-grid">
        <div>
          <h1 style="margin:0 0 4px;font-size:1.6rem;color:#0f172a">${s.company || 'QUOTATION'}</h1>
          ${s.tagline ? `<div style="color:#64748b;font-size:0.95rem;margin-bottom:6px">${s.tagline}</div>` : ''}
          <div style="font-size:0.85rem;color:#475569;line-height:1.4">
            ${[s.address1, s.address2, s.city, s.state && (s.state + (s.pincode ? ' - ' + s.pincode : ''))].filter(Boolean).join(', ')}<br>
            ${[s.phone && 'Phone: ' + s.phone, s.email && 'Email: ' + s.email, s.website].filter(Boolean).join(' &bull; ')}<br>
            ${s.gstin ? `<b>GSTIN:</b> ${s.gstin}` : ''}
          </div>
        </div>
        <div class="meta-box">
          <div style="font-weight:700;font-size:1.2rem;color:#0284c7;margin-bottom:8px">QUOTATION</div>
          <table style="border-collapse:collapse">
            <tr><td style="color:#64748b">Quote No:</td><td><b>${q.no}</b></td></tr>
            <tr><td style="color:#64748b">Date:</td><td><b>${q.date}</b></td></tr>
            <tr><td style="color:#64748b">Valid Until:</td><td><b>${q.validUntil || (q.validity ? q.validity + ' days' : '30 days')}</b></td></tr>
            ${q.rev ? `<tr><td style="color:#64748b">Revision:</td><td>${q.rev}</td></tr>` : ''}
          </table>
        </div>
      </div>

      <!-- Parties -->
      <div class="party-grid">
        <div style="background:#f8fafc;padding:14px;border-radius:8px;border:1px solid #e2e8f0">
          <div style="font-size:0.75rem;text-transform:uppercase;color:#64748b;font-weight:700;margin-bottom:4px">Quotation For:</div>
          <div style="font-weight:700;font-size:1.05rem;color:#0f172a">${c.name || 'Valued Customer'}</div>
          ${c.contact ? `<div>Attn: ${c.contact}</div>` : ''}
          ${c.site ? `<div>Site: ${c.site}</div>` : ''}
          ${c.phone ? `<div>Phone: ${c.phone}</div>` : ''}
          ${c.email ? `<div>Email: ${c.email}</div>` : ''}
          ${c.gstin ? `<div>GSTIN: ${c.gstin}</div>` : ''}
        </div>
        <div style="background:#f8fafc;padding:14px;border-radius:8px;border:1px solid #e2e8f0">
          <div style="font-size:0.75rem;text-transform:uppercase;color:#64748b;font-weight:700;margin-bottom:4px">Project Details:</div>
          <div style="font-weight:700;font-size:1.05rem;color:#0f172a">${q.project || 'Supply and Installation'}</div>
          ${q.subject ? `<div style="margin-top:6px;font-size:0.9rem"><b>Sub:</b> ${q.subject}</div>` : ''}
        </div>
      </div>

      <!-- Line Items -->
      <table class="doc-table">
        <thead>
          <tr>
            <th style="width:30px;text-align:center">#</th>
            <th>Item &amp; Description</th>
            <th style="text-align:right">Size</th>
            <th style="text-align:right">Qty</th>
            <th style="text-align:right">Rate</th>
            <th style="text-align:right">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${lineRowsHtml}
        </tbody>
      </table>

      <!-- Totals & Payment Summary -->
      <div style="display:flex;justify-content:flex-end;margin-top:20px">
        <div style="width:100%;max-width:360px">
          <table class="tot-table">
            <tr><td style="color:#64748b">Subtotal</td><td style="text-align:right;font-weight:600">${inr(subtotal)}</td></tr>
            ${discount ? `<tr><td style="color:#64748b">Discount</td><td style="text-align:right;color:#dc2626">&minus;${inr(discount)}</td></tr>` : ''}
            ${extras ? `<tr><td style="color:#64748b">Extra Charges</td><td style="text-align:right">${inr(extras)}</td></tr>` : ''}
            <tr><td style="color:#64748b">Taxable Value</td><td style="text-align:right;font-weight:600">${inr(taxable)}</td></tr>
            ${gstRate ? `<tr><td style="color:#64748b">GST (${gstRate}%)</td><td style="text-align:right">${inr(gstAmt)}</td></tr>` : ''}
            <tr style="border-top:2px solid #0f172a;font-size:1.15rem"><td style="padding-top:10px;font-weight:700">Grand Total</td><td style="padding-top:10px;text-align:right;font-weight:700;color:#0f172a">${inr(grandTotal)}</td></tr>
          </table>
        </div>
      </div>

      <!-- Payment Schedule -->
      ${paymentsHtml ? `
        <div style="margin-top:30px">
          <h4 style="margin:0 0 10px;font-size:0.95rem;color:#334155">Payment Schedule</h4>
          <table style="width:100%;max-width:500px;border-collapse:collapse;font-size:0.9rem">
            <tbody>${paymentsHtml}</tbody>
          </table>
        </div>
      ` : ''}

      <!-- Bank Details & UPI QR -->
      ${(b.acNo || b.acName || b.ifsc || b.upiId) ? `
        <div style="margin-top:30px;background:#f8fafc;padding:16px 20px;border-radius:8px;border:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px">
          <div>
            <h4 style="margin:0 0 8px;font-size:0.95rem;color:#334155">Bank Details for Payment</h4>
            <div style="font-size:0.85rem;color:#475569;line-height:1.5">
              ${[b.acName && 'Account Name: <b>' + b.acName + '</b>', b.bank && 'Bank: <b>' + b.bank + '</b>', b.acNo && 'A/C No: <b>' + b.acNo + '</b>', b.ifsc && 'IFSC: <b>' + b.ifsc + '</b>', b.branch && 'Branch: ' + b.branch].filter(Boolean).join('<br>')}
              ${b.upiId ? `<br><b>UPI ID:</b> ${b.upiId}` : ''}
            </div>
          </div>
          ${b.upiId ? `
            <div style="text-align:center">
              <canvas id="upiQr" width="96" height="96" style="border:1px solid #cbd5e1;border-radius:6px;background:#fff"></canvas>
              <div style="font-size:0.75rem;color:#64748b;margin-top:4px">Scan with any UPI app</div>
            </div>
            <script>
            try {
              const cv = document.getElementById('upiQr');
              if (cv && typeof QRCode !== 'undefined') {
                const uri = 'upi://pay?pa=' + encodeURIComponent('${b.upiId}') + '&pn=' + encodeURIComponent('${s.company || 'Company'}') + '&cu=INR&tn=' + encodeURIComponent('${q.no} Payment');
                QRCode.toCanvas(cv, uri, { width: 96, margin: 1 });
              }
            } catch(e) {}
            </script>
          ` : ''}
        </div>
      ` : ''}

      <!-- Terms & Conditions -->
      ${termsHtml ? `
        <div style="margin-top:30px">
          <h4 style="margin:0 0 8px;font-size:0.95rem;color:#334155">Terms and Conditions</h4>
          <ol style="margin:0;padding-left:20px;font-size:0.85rem;color:#475569;line-height:1.5">${termsHtml}</ol>
        </div>
      ` : ''}
    </div>

    <!-- Client Acceptance Form -->
    <div class="accept-section no-print">${acceptSection}</div>
  </div>
</body>
</html>`);
});

// ── Client accepts quotation online ───────────────────────────────────────
app.post('/q/:token/accept', express.json(), (req, res) => {
  const name = String(req.body && req.body.name || '').trim();
  if (name.length < 2) return res.status(400).json({ error: 'Full name required' });
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).json({ error: 'Not found' });
  const q = data.quotes.find(x => x.shareToken === req.params.token);
  if (!q) return res.status(404).json({ error: 'Link expired' });
  if (q.acceptedBy) return res.json({ ok: true, alreadyAccepted: true });
  if (q.status !== 'sent') return res.status(400).json({ error: 'Quote is not in sent status' });

  q.acceptedBy = name;
  q.acceptedAt = Date.now();
  q.status = 'won';
  q.updatedAt = Date.now();
  q.log = q.log || [];
  q.log.push({ t: Date.now(), u: name + ' (client)', x: 'Accepted online via shared link' });
  saveDb(data);
  res.json({ ok: true });
});

// ── AI Quote Assistant: draft line items from natural language enquiry ─────
app.post('/api/ai/draft-items', auth, express.json(), async (req, res) => {
  const data = getDb();
  const catalog = (data && data.products) || [];
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.json([]);

  // Check if Anthropic API key is available
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const prompt = `You convert a customer's enquiry into quotation line items for architectural windows and doors.
Catalog of products (match by name or id):
${JSON.stringify(catalog.map(c => ({ id: c.id, name: c.name, glyph: c.glyph, rate: c.rate, cost: c.cost, minArea: c.minArea })))}

Enquiry: """${text.slice(0, 2500)}"""

Reply with ONLY a JSON array, no extra commentary or markdown:
[{"productId": string, "name": string, "glyph": "slider"|"casement"|"fixed"|"door", "w": number, "h": number, "qty": number, "rate": number, "cost": number, "spec": string}]
Use standard mm for width and height (e.g. 1500 x 1200). If dimensions given in feet/inches, convert to mm (1 ft = 304.8 mm). Default quantity is 1 if unspecified.`;

      const aiRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-3-5-sonnet-20241022',
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }]
        })
      });
      const aiData = await aiRes.json();
      let rawText = (aiData.content && aiData.content[0] && aiData.content[0].text) || '';
      rawText = rawText.replace(/```json/g, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(rawText);
      if (Array.isArray(parsed) && parsed.length) return res.json(parsed);
    } catch (e) {
      console.warn('[AI Assistant] Anthropic call failed, falling back to smart heuristic parser:', e.message);
    }
  }

  // Heuristic parser fallback: matches quantities, dimensions and product types
  const items = [];
  const clauses = text.split(/[\n,;]+|\band\b/i).map(s => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    const qtyMatch = clause.match(/^(\d+)\s*(?:nos?|pieces?|units?|sets?)?\s+/i) || clause.match(/(\d+)\s*(?:nos?|pieces?|units?|sets?)/i);
    const qty = qtyMatch ? parseInt(qtyMatch[1], 10) : 1;

    let w = 1200, h = 1200;
    const dimMatch = clause.match(/(\d+(?:\.\d+)?)\s*(?:x|\*|by)\s*(\d+(?:\.\d+)?)\s*(mm|ft|feet|in|inch|m)?/i);
    if (dimMatch) {
      let d1 = parseFloat(dimMatch[1]), d2 = parseFloat(dimMatch[2]);
      const unit = (dimMatch[3] || '').toLowerCase();
      if (unit.startsWith('ft') || (d1 < 20 && d2 < 20 && !unit.includes('m'))) {
        d1 = Math.round(d1 * 304.8);
        d2 = Math.round(d2 * 304.8);
      } else if (unit.startsWith('in')) {
        d1 = Math.round(d1 * 25.4);
        d2 = Math.round(d2 * 25.4);
      } else if (unit === 'm') {
        d1 = Math.round(d1 * 1000);
        d2 = Math.round(d2 * 1000);
      }
      w = d1;
      h = d2;
    }

    let glyph = 'slider';
    const lower = clause.toLowerCase();
    if (lower.includes('case') || lower.includes('openable')) glyph = 'casement';
    else if (lower.includes('fix')) glyph = 'fixed';
    else if (lower.includes('door')) glyph = 'door';
    else if (lower.includes('slid')) glyph = 'slider';

    const prod = catalog.find(p => p.glyph === glyph) ||
      catalog.find(p => lower.includes(p.name.toLowerCase())) ||
      catalog[0];

    const name = prod ? prod.name : (glyph.charAt(0).toUpperCase() + glyph.slice(1) + ' Window');
    const rate = prod ? prod.rate : 450;
    const cost = prod ? (prod.cost || 0) : 320;

    items.push({
      productId: prod ? prod.id : null,
      name,
      glyph: prod ? prod.glyph : glyph,
      w,
      h,
      qty,
      rate,
      cost,
      spec: clause.trim()
    });
  }

  res.json(items);
});

// ── Payment tracking ───────────────────────────────────────────────────────
app.post('/api/quotes/:id/payments', auth, express.json(), (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).json({ error: 'No data' });
  const q = data.quotes.find(x => x.id === req.params.id);
  const access = assertQuoteTenantAccess(req, q);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const { milestone, amount, mode, reference } = req.body || {};
  if (!amount || isNaN(parseFloat(amount))) return res.status(400).json({ error: 'Valid amount required' });

  if (!q.payments) q.payments = [];
  const payment = {
    id: require('crypto').randomBytes(8).toString('hex'),
    milestone: String(milestone || '').trim(),
    amount: parseFloat(amount),
    mode: String(mode || '').trim(),
    reference: String(reference || '').trim(),
    receivedOn: new Date().toISOString().slice(0, 10),
    recordedAt: Date.now(),
    recordedBy: req.userId
  };
  q.payments.push(payment);
  q.updatedAt = Date.now();
  q.log = q.log || [];
  q.log.push({ t: Date.now(), u: req.userId, x: `Payment recorded: ${mode || 'cash'} ₹${amount} for ${milestone || 'payment'}` });

  const paid = q.payments.reduce((a, p) => a + p.amount, 0);
  saveDb(data);
  res.json({ ok: true, paid, payment });
});

app.get('/api/quotes/:id/payments', auth, (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.status(404).json({ error: 'No data' });
  const q = data.quotes.find(x => x.id === req.params.id);
  const access = assertQuoteTenantAccess(req, q);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const paid = (q.payments || []).reduce((a, p) => a + p.amount, 0);
  res.json({ payments: q.payments || [], paid });
});

// ── Follow-up list (sent > 3 days ago, not yet accepted) ──────────────────
app.get('/api/followups', auth, (req, res) => {
  const data = getDb();
  if (!data || !data.quotes) return res.json([]);
  const tenantId = resolveTenantId(req.userId);
  if (!tenantId) return res.status(403).json({ error: 'Unauthorized' });
  const threeDaysAgo = Date.now() - 3 * 24 * 3600 * 1000;
  const rows = data.quotes
    .filter(q => (!q.companyId || q.companyId === tenantId) && !q.superseded && q.status === 'sent' && q.sentAt && q.sentAt < threeDaysAgo)
    .sort((a, b) => a.sentAt - b.sentAt)
    .slice(0, 15)
    .map(q => ({
      id: q.id,
      no: q.no,
      customerName: q.cust && q.cust.name || '',
      phone: q.cust && q.cust.phone || '',
      total: q.total || 0,
      sentAt: q.sentAt,
      viewCount: q.viewCount || 0,
      daysSince: Math.floor((Date.now() - q.sentAt) / 86400000),
      shareToken: q.shareToken || null
    }));
  res.json(rows);
});

// ── Universal Document Engine Endpoints (Phase 1) ─────────────────────────
const docEngine = require('./documents.js');

function getDocUserCtx(req) {
  const data = getDb();
  if (req.userId === 'master') {
    return {
      id: 'master',
      name: 'Master Admin',
      role: 'master',
      companyId: 'master',
      companyCode: 'MRQ',
      isMaster: true
    };
  }
  const user = (data.users || []).find(u => u.id === req.userId) || { id: req.userId, name: 'User', role: 'admin' };
  const coId = user.companyId || 'default';
  const targetCompany = (data.companies || []).find(c => c.id === coId);
  const companyCode = targetCompany && targetCompany.code ? targetCompany.code : 'CTB';
  return {
    id: user.id,
    name: user.name || user.username || 'User',
    role: user.role || 'user',
    companyId: coId,
    companyCode: companyCode,
    isMaster: false
  };
}

// 1. List documents
app.get('/api/documents', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const { docType, status, showAllRevs } = req.query;
    const docs = await docEngine.listDocuments({
      companyId: ctx.companyId,
      docType: docType || 'all',
      status: status || 'all',
      showAllRevs: showAllRevs === 'true',
      isMaster: ctx.isMaster
    });
    res.json(docs);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 2. Create document
app.post('/api/documents', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const body = req.body || {};
    body.companyId = ctx.companyId;
    body.companyCode = ctx.companyCode;
    const doc = await docEngine.createDocument(body, ctx);
    res.json(doc);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 3. Get document by id
app.get('/api/documents/:id', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    res.json(doc);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 4. Update document
app.put('/api/documents/:id', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    const updated = await docEngine.updateDocument(req.params.id, req.body, ctx);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/documents/:id', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    const result = await docEngine.deleteDocument(req.params.id, ctx);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 5. Create Revision (with mandatory reason)
app.post('/api/documents/:id/revise', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    const { revReason } = req.body || {};
    const rev = await docEngine.createRevision(req.params.id, revReason, ctx);
    res.json(rev);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 6. Get revision history
app.get('/api/documents/:id/history', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const history = await docEngine.getRevisionHistory(doc.rootId);
    res.json(history);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 7. Compare revisions
app.get('/api/documents/:id/compare/:targetId', auth, async (req, res) => {
  try {
    const diff = await docEngine.compareRevisions(req.params.id, req.params.targetId);
    res.json(diff);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 8. Set status
app.post('/api/documents/:id/status', auth, async (req, res) => {
  try {
    const { status, reason } = req.body || {};
    const ctx = getDocUserCtx(req);
    const updated = await docEngine.setDocumentStatus(req.params.id, status, reason, ctx);

    // Auto-post to accounting ledger when Tax Invoice or RA Bill is officially issued
    if (status === 'issued' && (updated.docType === 'inv' || updated.docType === 'ra')) {
      try {
        const { postSalesInvoiceVoucher } = require('./vouchers.js');
        await postSalesInvoiceVoucher(updated, ctx);
      } catch (postErr) {
        console.error('[Accounting Auto-Post Error]:', postErr.message);
      }
    }

    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 9. Convert Quote to Document
app.post('/api/documents/convert-from-quote/:quoteId', auth, async (req, res) => {
  try {
    const data = getDb();
    const quote = (data.quotes || []).find(q => q.id === req.params.quoteId);
    if (!quote) return res.status(404).json({ error: 'Quote not found' });

    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && quote.companyId && quote.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Forbidden: cross-tenant quote conversion denied' });
    }
    const { targetDocType } = req.body || { targetDocType: 'pi' };

    let lines = [];

    if (targetDocType === 'mrl') {
      const tpls = (data.productTemplates && data.productTemplates.length) ? data.productTemplates : costingEngine.getSeedTemplates();
      const settings = data.costingSettings || costingEngine.getDefaultCostingSettings();
      const allMats = data.materials || [];
      const rates = {
        glass: allMats.filter(m => m.category === 'glass'),
        mesh: allMats.filter(m => m.category === 'mesh'),
        handle: allMats.filter(m => m.category === 'hardware'),
        allTemplates: tpls
      };

      const extracted = [];
      (quote.lines || []).forEach((l, idx) => {
        if (l.type === 'size' || l.w || l.h) {
          const tpl = tpls.find(t => t.id === l.template_id || t.template_key === l.template_id || t.id === l.templateKey) || tpls[0];
          const calc = costingEngine.calculateItem(tpl, tpl.lines, Number(l.w) || 4, Number(l.h) || 4, l, settings, rates, tpls);
          const qQty = Number(l.qty) || 1;
          (calc.lines || []).forEach(bl => {
            const isProf = bl.kind === 'profile';
            const matchedMat = allMats.find(m => m.code === bl.profile_no || (bl.profile_no && m.code && String(m.code).trim() === String(bl.profile_no).trim()));
            const code = bl.profile_no || (matchedMat && matchedMat.code) || bl.code || (isProf ? ('PROF-' + (bl.sl_no || idx + 1)) : ('HW-' + (bl.sl_no || idx + 1)));
            const brand = (tpl && (tpl.series || tpl.brand)) || (matchedMat && matchedMat.brand) || (isProf ? 'Domal 27' : (bl.kind === 'glass' ? 'Saint-Gobain' : 'Standard'));
            const reqQty = Math.round((bl.totalMetres ? (bl.totalMetres * qQty) : ((bl.evaluatedNos || bl.nos || 1) * qQty)) * 100) / 100;
            const unit = isProf ? 'mtr' : (bl.kind === 'glass' || bl.kind === 'mesh' ? 'sqm' : (bl.kind === 'gasket' || bl.kind === 'brush_seal' ? 'mtr' : 'nos'));
            const amt = Math.round((bl.amount || 0) * qQty * 100) / 100;

            extracted.push({
              code: String(code),
              brand: String(brand),
              name: bl.description || bl.name || 'Raw Material',
              desc: `For Opening: ${l.name || 'Window'} (${l.w}×${l.h} ${quote.dimUnit || 'ft'}) [Qty: ${qQty}]`,
              category: bl.kind || 'profile',
              qty: reqQty,
              unit,
              rate: reqQty > 0 ? Math.round(amt / reqQty) : (Number(bl.unit_price) || 0),
              taxable: amt,
              hsn: isProf ? '7610' : (bl.kind === 'glass' ? '7005' : '8302'),
              disc: 0,
              gstRate: quote.gstRate || 18
            });
          });
        } else {
          extracted.push({
            code: l.code || ('BOQ-' + (idx + 1)),
            brand: l.brand || 'Standard',
            name: l.name || l.desc || 'BOQ Item',
            desc: l.spec || '',
            category: 'boq',
            qty: Number(l.qty) || 1,
            unit: l.unit || 'nos',
            rate: Number(l.rate) || 0,
            taxable: (Number(l.qty) || 1) * (Number(l.rate) || 0),
            hsn: l.hsn || '7610',
            disc: Number(l.disc) || 0,
            gstRate: quote.gstRate || 18
          });
        }
      });

      // Group identical materials (same code, brand, name, and unit) to present clean consolidated requisition
      const groupedMap = new Map();
      extracted.forEach(item => {
        const key = `${item.code}__${item.brand}__${item.name}__${item.unit}`;
        if (!groupedMap.has(key)) {
          groupedMap.set(key, { ...item });
        } else {
          const ex = groupedMap.get(key);
          ex.qty = Math.round((ex.qty + item.qty) * 100) / 100;
          ex.taxable = Math.round((ex.taxable + item.taxable) * 100) / 100;
          ex.rate = ex.qty > 0 ? Math.round(ex.taxable / ex.qty) : ex.rate;
        }
      });

      lines = Array.from(groupedMap.values());
    } else {
      lines = (quote.lines || []).map(l => ({
        code: l.code || '',
        brand: l.brand || '',
        name: l.name || l.desc || 'Line Item',
        desc: l.spec || l.desc || '',
        hsn: l.hsn || '7610',
        qty: Number(l.qty) || 1,
        unit: l.unit || (quote.dimUnit || 'sqft'),
        rate: Number(l.rate) || 0,
        disc: Number(l.disc) || 0,
        discType: quote.discType || 'pct',
        gstRate: quote.gstRate || 18
      }));
    }

    const doc = await docEngine.createDocument({
      companyId: ctx.companyId,
      companyCode: ctx.companyCode,
      docType: targetDocType,
      date: new Date().toISOString().slice(0, 10),
      cust: quote.cust || {},
      shipping: quote.shipping || {
        name: (quote.cust && quote.cust.name) || 'Site Store / Consignee',
        address: quote.site || (quote.cust && quote.cust.address) || '',
        city: (quote.cust && quote.cust.city) || '',
        state: quote.pos || (quote.cust && quote.cust.state) || 'Tamil Nadu',
        stateCode: (quote.cust && quote.cust.stateCode) || '33',
        pincode: (quote.cust && quote.cust.pincode) || '',
        gstin: (quote.cust && quote.cust.gstin) || '',
        phone: (quote.cust && quote.cust.phone) || ''
      },
      subject: quote.subject || '',
      project: quote.project || quote.projectName || '',
      projectCode: quote.projectCode || quote.projectNo || '',
      site: quote.site || '',
      poNo: quote.poNo || quote.customerPo || '',
      poDate: quote.poDate || '',
      vehicleNo: quote.vehicleNo || '',
      ewayBillNo: quote.ewayBillNo || '',
      ewayBillDate: quote.ewayBillDate || '',
      transporter: quote.transporter || '',
      lrNo: quote.lrNo || '',
      pos: quote.pos || 'Tamil Nadu',
      lines,
      terms: targetDocType === 'mrl'
        ? '1. Materials issued strictly against approved cutting list and fabrication indent.\n2. Any wastage exceeding approved percentage requires written variance authorization.\n3. Balance unutilized offcuts and glass pieces must be returned to store with job number reference.'
        : (quote.terms || ''),
      notes: targetDocType === 'mrl'
        ? `Material Requisition List (MRL) generated from Quotation ${quote.no} (Rev ${quote.rev || 0})`
        : `Converted from Quotation ${quote.no} (Rev ${quote.rev || 0})`,
      sourceDocId: quote.id,
      sourceDocNo: quote.no,
      sourceDocType: 'quote',
      sourceRev: quote.rev || 0
    }, ctx);

    res.json(doc);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ── Phase 2: Delivery Challan & E-Way Bill Endpoints ──────────────────────
const challanModule = require('./challan.js');
const ewaybillModule = require('./ewaybill.js');

// 10. Delivery Challan PDF Download (With Value or Without Value)
app.get('/api/documents/:id/challan/pdf', pdfLimiter, auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).send('Document not found');
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).send('Unauthorized');
    }

    const mode = req.query.mode === 'without_value' ? 'without_value' : 'with_value';
    const withValue = mode === 'with_value';
    const data = getDb();
    const settings = (data.companySettings && data.companySettings[doc.companyId]) || data.settings || {};

    const pdfBuffer = await challanModule.generateDeliveryChallanPdf(doc, settings, withValue);
    await challanModule.logChallanAccess(doc.id, mode, ctx);

    const safeFilename = `Challan_${(doc.no || 'dc').replace(/[/\\?%*:|"<>]/g, '_')}_${mode}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[Challan PDF Error]:', err);
    res.status(500).send('Error generating Delivery Challan PDF: ' + err.message);
  }
});

// 11. Generate Official E-Way Bill JSON (Phase A)
app.post('/api/documents/:id/ewaybill/json', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const data = getDb();
    const settings = (data.companySettings && data.companySettings[doc.companyId]) || data.settings || {};
    const transport = req.body || {};

    const ewbResult = ewaybillModule.generateOfficialEwayBillJson(doc, transport, settings);
    res.json(ewbResult);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 12. Save E-Way Bill Details after portal upload
app.post('/api/documents/:id/ewaybill/record', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    if (!ctx.isMaster && doc.companyId !== ctx.companyId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const { ewbNo, ewbDate, ewbValidUpto } = req.body || {};
    if (!ewbNo) return res.status(400).json({ error: 'E-Way Bill Number is required' });

    doc.metadata = doc.metadata || {};
    doc.metadata.ewbNo = String(ewbNo).trim();
    doc.metadata.ewbDate = ewbDate || new Date().toISOString().slice(0, 10);
    doc.metadata.ewbValidUpto = ewbValidUpto || '';

    doc.log = doc.log || [];
    doc.log.push({
      t: Date.now(),
      u: ctx.name,
      x: `Recorded E-Way Bill #${ewbNo}`,
      reason: `Validity: ${ewbValidUpto || 'Standard'}`
    });

    const { saveDoc } = require('./documents.js');
    await saveDoc(doc);
    res.json({ ok: true, metadata: doc.metadata });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 13. Pending Delivery Quantities Tracker
app.get('/api/documents/:id/pending-deliveries', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);
    const tracking = await challanModule.getPendingDeliveryQuantities(req.params.id, ctx.companyId);
    res.json(tracking);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// ── Phase 3: Site Measurement Sheet & RA Bill Endpoints ──────────────────
const measurementModule = require('./measurement.js');
const rabillModule = require('./rabill.js');

// 14. Get / Generate Measurement Sheet
app.get('/api/documents/:id/measurement', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const mSheet = doc.metadata && doc.metadata.measurementSheet ? doc.metadata.measurementSheet : {
      sheetNo: `M-${doc.no}`,
      date: doc.date || new Date().toISOString().slice(0, 10),
      status: 'draft',
      rows: (doc.lines || []).map(l => ({
        itemId: l.id,
        itemDesc: l.name || l.desc,
        location: 'Ground Floor',
        nos: 1,
        length: l.w ? Number(l.w) : 10,
        breadth: l.h ? Number(l.h) : 5,
        height: 1,
        deduction: 0,
        uom: l.unit || 'sqft',
        remarks: ''
      }))
    };
    res.json(mSheet);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 15. Save Measurement Sheet
app.post('/api/documents/:id/measurement', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const ctx = getDocUserCtx(req);

    const sheetData = req.body || {};
    doc.metadata = doc.metadata || {};
    doc.metadata.measurementSheet = sheetData;

    doc.log = doc.log || [];
    doc.log.push({
      t: Date.now(),
      u: ctx.name,
      x: `Updated Site Measurement Sheet (${(sheetData.rows || []).length} entries)`,
      reason: sheetData.status || 'Verified'
    });

    const { saveDoc } = require('./documents.js');
    await saveDoc(doc);
    res.json({ ok: true, measurementSheet: doc.metadata.measurementSheet });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 16. Download Measurement Sheet PDF Annexure
app.get('/api/documents/:id/measurement/pdf', pdfLimiter, auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).send('Document not found');
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const settings = (data.companySettings && data.companySettings[doc.companyId]) || data.settings || {};

    const mSheet = (doc.metadata && doc.metadata.measurementSheet) || {
      sheetNo: `M-${doc.no}`,
      date: doc.date,
      status: 'Verified',
      rows: (doc.lines || []).map(l => ({
        itemDesc: l.name,
        nos: l.qty || 1,
        length: 10,
        breadth: 5,
        uom: l.unit || 'sqft'
      }))
    };

    const pdfBuffer = await measurementModule.generateMeasurementSheetPdf(mSheet, doc, settings);
    const safeFilename = `Measurement_Annexure_${(doc.no || 'doc').replace(/[/\\?%*:|"<>]/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[Measurement PDF Error]:', err);
    res.status(500).send('Error generating Measurement Sheet PDF: ' + err.message);
  }
});

// 17. Generate Line-by-Line Variation Statement
app.get('/api/documents/:id/variation', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const mSheet = (doc.metadata && doc.metadata.measurementSheet) || { rows: [] };
    const measuredAbstract = measurementModule.compileMeasurementAbstract(mSheet.rows || []);
    const statement = measurementModule.generateVariationStatement(doc.lines || [], measuredAbstract);
    res.json(statement);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 18. Calculate RA Bill Progress Values
app.post('/api/documents/:id/rabill/calculate', auth, async (req, res) => {
  try {
    const doc = await docEngine.getDocumentById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const summary = rabillModule.calculateRaBillSummary({
      lines: req.body.lines || doc.lines || [],
      advanceRecoveryPct: req.body.advanceRecoveryPct,
      retentionPct: req.body.retentionPct,
      tdsSection: req.body.tdsSection,
      labourCessPct: req.body.labourCessPct,
      otherDeductions: req.body.otherDeductions,
      gstRate: doc.gstRate || 18,
      isInterState: doc.isInterState || false
    });
    res.json(summary);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── Phase 4: Accounting Core (Double-Entry & Financial Reports) ──────
const accountsModule = require('./accounts.js');
const vouchersModule = require('./vouchers.js');
const reportsModule = require('./reports.js');

// 19. Get Chart of Accounts & Ledgers
app.get('/api/accounts', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const ledgers = await accountsModule.getCompanyLedgers(ctx.companyId, data.customers || [], data.vendors || []);
    res.json({
      groups: accountsModule.STANDARD_GROUPS,
      ledgers
    });
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 20. Create Custom Ledger
app.post('/api/accounts', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const ledger = await accountsModule.createLedger(ctx.companyId, req.body || {});
    res.json(ledger);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 21. List Vouchers
app.get('/api/vouchers', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const { getCollection } = require('./db.js');
    const col = await getCollection('vouchers');
    const query = { companyId: ctx.companyId };
    if (req.query.type && req.query.type !== 'all') {
      query.voucherType = req.query.type;
    }
    const vouchers = await col.find(query).toArray();
    res.json(vouchers.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)));
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 22. Create Balanced Double-Entry Voucher
app.post('/api/vouchers', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const voucherData = { ...req.body, companyId: ctx.companyId };
    const voucher = await vouchersModule.createVoucher(voucherData, ctx);
    res.json(voucher);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 23. Cancel Voucher
app.post('/api/vouchers/:id/cancel', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const cancelled = await vouchersModule.cancelVoucher(req.params.id, req.body.reason, ctx);
    res.json(cancelled);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 24. Report: Day Book
app.get('/api/reports/daybook', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const daybook = await reportsModule.getDayBook(ctx.companyId, req.query.from, req.query.to);
    res.json(daybook);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 25. Report: Ledger Statement
app.get('/api/reports/ledger/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const statement = await reportsModule.getLedgerStatement(
      ctx.companyId,
      req.params.id,
      req.query.from,
      req.query.to,
      data.customers || [],
      data.vendors || []
    );
    res.json(statement);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 26. Report: Trial Balance
app.get('/api/reports/trialbalance', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const tb = await reportsModule.getTrialBalance(
      ctx.companyId,
      req.query.asOfDate,
      data.customers || [],
      data.vendors || []
    );
    res.json(tb);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 27. Report: Profit & Loss Statement
app.get('/api/reports/pnl', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const pnl = await reportsModule.getProfitAndLoss(
      ctx.companyId,
      req.query.from,
      req.query.to,
      data.customers || [],
      data.vendors || []
    );
    res.json(pnl);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 28. Report: Balance Sheet
app.get('/api/reports/balancesheet', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const bs = await reportsModule.getBalanceSheet(
      ctx.companyId,
      req.query.asOfDate,
      data.customers || [],
      data.vendors || []
    );
    res.json(bs);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 29. Report: GSTR-1 & GSTR-3B Summary
app.get('/api/reports/gst', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const gst = await reportsModule.getGstSummary(
      ctx.companyId,
      req.query.from,
      req.query.to
    );
    res.json(gst);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// ─── Phase 5: Bank Statement Upload & Suspense Engine ───────────────────
const bankModule = require('./bank.js');

// 30. Upload & Auto-Process Bank Statement
app.post('/api/bank/upload', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const { rawCsv, bankAccountId = 'led_bank_default' } = req.body || {};
    const result = await bankModule.processBankStatement({
      companyId: ctx.companyId,
      bankAccountId,
      rawCsv,
      customers: data.customers || [],
      vendors: data.vendors || [],
      user: ctx
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 31. Get Suspense Items & Notification Metrics
app.get('/api/bank/suspense', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const summary = await bankModule.getSuspenseSummary(ctx.companyId);
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 32. Resolve Suspense Transaction
app.post('/api/bank/suspense/:id/resolve', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await bankModule.resolveSuspenseTransaction(req.params.id, req.body || {}, ctx);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 33. Get Learned Rules
app.get('/api/bank/rules', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const { getCollection } = require('./db.js');
    const col = await getCollection('bank_rules');
    const rules = await col.find({ companyId: ctx.companyId }).toArray();
    res.json(rules);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// ─── Phase 6: Projects, Petty Cash & Procurement Chain ─────────────────
const projectsModule = require('./projects.js');
const pettyCashModule = require('./pettycash.js');
const procurementModule = require('./procurement.js');

// 34. List Projects
app.get('/api/projects', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const list = await projectsModule.getProjects(ctx.companyId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 35. Create Project
app.post('/api/projects', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const project = await projectsModule.createProject(ctx.companyId, req.body || {}, ctx);
    res.json(project);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 36. Project Financials & Budget Analytics
app.get('/api/projects/:id/financials', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const fin = await projectsModule.getProjectFinancials(ctx.companyId, req.params.id);
    res.json(fin);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 37. Get Petty Cash Balance
app.get('/api/pettycash/balance', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const balance = await pettyCashModule.getPettyCashBalance(ctx.companyId, req.query.site || 'Main Site');
    res.json({ balance });
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 38. Record Petty Cash Top-up
app.post('/api/pettycash/topup', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await pettyCashModule.recordPettyCashTopup(ctx.companyId, req.body || {}, ctx);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 39. Record Petty Cash Expense
app.post('/api/pettycash/expense', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await pettyCashModule.recordPettyCashExpense(ctx.companyId, req.body || {}, ctx);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 40. Reconcile Physical Cash
app.post('/api/pettycash/reconcile', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await pettyCashModule.reconcilePhysicalCash(ctx.companyId, req.body.site || 'Main Site', req.body.physicalCount, ctx);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 41. 3-Way Match Verification (Vendor Invoice vs PO vs GRN)
app.post('/api/procurement/3way-match', auth, async (req, res) => {
  try {
    const { poLines, grnLines, invoiceLines, options } = req.body || {};
    const audit = procurementModule.performThreeWayMatch(poLines || [], grnLines || [], invoiceLines || [], options || {});
    res.json(audit);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── M1: Tally Masters (Stock Groups, Items, Units, Godowns, Price Lists, Cost Centres, Currencies) ───
const stockGroupsModule = require('./stock-groups.js');
const stockItemsModule = require('./stock-items.js');
const unitsModule = require('./units.js');
const godownsModule = require('./godowns.js');
const priceListsModule = require('./price-lists.js');
const costCentresModule = require('./cost-centres.js');
const currenciesModule = require('./currencies.js');

// --- Stock Groups CRUD ---
app.get('/api/stock-groups', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockGroupsModule.listStockGroups(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/stock-groups', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockGroupsModule.createStockGroup(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/stock-groups/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockGroupsModule.updateStockGroup(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/stock-groups/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockGroupsModule.deleteStockGroup(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Stock Items CRUD ---
app.get('/api/stock-items', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const filters = {};
    if (req.query.stockGroupId) filters.stockGroupId = req.query.stockGroupId;
    if (req.query.search) filters.search = req.query.search;
    res.json(await stockItemsModule.listStockItems(ctx.companyId, filters));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.get('/api/stock-items/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const item = await stockItemsModule.getStockItem(ctx.companyId, req.params.id);
    if (!item) return res.status(404).json({ error: 'Stock item not found' });
    res.json(item);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/stock-items', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockItemsModule.createStockItem(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/stock-items/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockItemsModule.updateStockItem(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/stock-items/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await stockItemsModule.deleteStockItem(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Units of Measure CRUD ---
app.get('/api/units', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await unitsModule.listUnits(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/units', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await unitsModule.createUnit(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/units/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await unitsModule.updateUnit(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/units/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await unitsModule.deleteUnit(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Godowns / Locations CRUD ---
app.get('/api/godowns', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await godownsModule.listGodowns(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/godowns', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await godownsModule.createGodown(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/godowns/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await godownsModule.updateGodown(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/godowns/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await godownsModule.deleteGodown(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Price Lists CRUD ---
app.get('/api/price-lists', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await priceListsModule.listPriceLists(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.get('/api/price-lists/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const pl = await priceListsModule.getPriceList(ctx.companyId, req.params.id);
    if (!pl) return res.status(404).json({ error: 'Price list not found' });
    res.json(pl);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/price-lists', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await priceListsModule.createPriceList(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/price-lists/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await priceListsModule.updatePriceList(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/price-lists/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await priceListsModule.deletePriceList(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Cost Centres CRUD ---
app.get('/api/cost-centres', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await costCentresModule.listCostCentres(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.get('/api/cost-centres/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const cc = await costCentresModule.getCostCentre(ctx.companyId, req.params.id);
    if (!cc) return res.status(404).json({ error: 'Cost centre not found' });
    res.json(cc);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/cost-centres', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await costCentresModule.createCostCentre(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/cost-centres/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await costCentresModule.updateCostCentre(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/cost-centres/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await costCentresModule.deleteCostCentre(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Currencies CRUD ---
app.get('/api/currencies', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await currenciesModule.listCurrencies(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});
app.post('/api/currencies', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await currenciesModule.createCurrency(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.put('/api/currencies/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await currenciesModule.updateCurrency(ctx.companyId, req.params.id, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.delete('/api/currencies/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await currenciesModule.deleteCurrency(ctx.companyId, req.params.id));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// --- Opening Balances Import & Verify ---
app.post('/api/accounts/opening-balances/import', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await accountsModule.importOpeningBalances(ctx.companyId, req.body.balances || []);
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});
app.get('/api/accounts/opening-balances/verify', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await accountsModule.verifyOpeningBalances(ctx.companyId);
    res.json(result);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── M2: Bill-by-Bill Allocations & Year-End Closing Routes ───
const billAllocationsModule = require('./bill-allocations.js');
const yearEndModule = require('./year-end.js');

// 1. Get Outstanding Summary across parties
app.get('/api/outstanding/summary', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const summary = await billAllocationsModule.getOutstandingSummary(ctx.companyId, req.query.type || 'all');
    res.json(summary);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 2. Get Open Bills & Outstanding for a Specific Party
app.get('/api/outstanding/party/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const bills = await billAllocationsModule.getPartyOutstanding(ctx.companyId, req.params.id);
    res.json(bills);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 3. Post a Manual Bill Allocation
app.post('/api/outstanding/allocate', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await billAllocationsModule.recordAllocation(ctx.companyId, req.body || {});
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 4. Year-End Financial Year Closing & Retained Earnings Transfer
app.post('/api/year-end/close', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await yearEndModule.closeFinancialYear(ctx.companyId, {
      ...req.body,
      user: ctx.user || {}
    });
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 5. Get Year-End Close Audit History
app.get('/api/year-end/history', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const history = await yearEndModule.getYearEndHistory(ctx.companyId);
    res.json(history);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── M3: Core Financial Reports Routes ───
// 1. Cash Book
app.get('/api/reports/cash-book', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getCashBook(ctx.companyId, req.query.from, req.query.to));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 2. Bank Book
app.get('/api/reports/bank-book', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getBankBook(ctx.companyId, req.query.from, req.query.to));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 3. Sales Register
app.get('/api/reports/sales-register', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getSalesRegister(ctx.companyId, req.query.from, req.query.to));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 4. Purchase Register
app.get('/api/reports/purchase-register', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getPurchaseRegister(ctx.companyId, req.query.from, req.query.to));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 5. Ratio Analysis
app.get('/api/reports/ratio-analysis', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getRatioAnalysis(ctx.companyId, req.query.date || new Date().toISOString().slice(0, 10)));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 6. Cash Flow Statement
app.get('/api/reports/cash-flow', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getCashFlowStatement(ctx.companyId, req.query.from, req.query.to));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 7. Fund Flow Statement
app.get('/api/reports/fund-flow', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getFundFlowStatement(ctx.companyId, req.query.from, req.query.to));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 8. Ageing Analysis
app.get('/api/reports/ageing', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await reportsModule.getBillAgeingAnalysis(ctx.companyId, req.query.date));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── M4: Inventory & Valuation Routes ───
const inventoryModule = require('./inventory.js');

// 1. Get Full Stock Summary Statement
app.get('/api/inventory/summary', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const summary = await inventoryModule.getStockSummary(ctx.companyId, {
      godownId: req.query.godownId,
      asOfDate: req.query.asOfDate
    });
    res.json(summary);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 2. Get Real-Time Stock On Hand for a Specific Item
app.get('/api/inventory/stock-on-hand/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const onHand = await inventoryModule.getStockOnHand(ctx.companyId, req.params.id, req.query.godownId, req.query.asOfDate);
    res.json(onHand);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 3. Post a Stock Movement (Inward or Outward)
app.post('/api/inventory/movements', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const doc = await inventoryModule.recordStockMovement(ctx.companyId, req.body || {});
    res.json(doc);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 4. FIFO Valuation for Stock Item
app.get('/api/inventory/valuation/fifo/:id', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const val = await inventoryModule.valuateStockFIFO(ctx.companyId, req.params.id);
    res.json(val);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 5. Reorder Level Alerts
app.get('/api/inventory/reorder-alerts', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const alerts = await inventoryModule.getReorderAlerts(ctx.companyId);
    res.json(alerts);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── M5: GST & Tax Compliance Routes (GSTR-1, GSTR-3B, GSTR-2B Recon, TDS/TCS) ───
const gstReturnsModule = require('./gst-returns.js');

// 1. Download Official GSTR-1 JSON Schema Payload
app.get('/api/gst/gstr1', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = await gstReturnsModule.generateGstr1Json(ctx.companyId, req.query.period, req.query.from, req.query.to);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="GSTR1_${req.query.period || 'current'}.json"`);
    res.send(JSON.stringify(data, null, 2));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 2. Get GSTR-3B Formatted Data
app.get('/api/gst/gstr3b', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = await gstReturnsModule.generateGstr3bData(ctx.companyId, req.query.from, req.query.to);
    res.json(data);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 3. Upload & Reconcile GSTR-2B
app.post('/api/gst/gstr2b-reconcile', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await gstReturnsModule.reconcileGstr2b(ctx.companyId, req.body.invoices || []);
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 4. Record TDS Deduction Entry
app.post('/api/tax/tds', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await gstReturnsModule.recordTdsEntry(ctx.companyId, req.body || {});
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 5. Get TDS / TCS Register
app.get('/api/tax/tds-register', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = await gstReturnsModule.getTdsRegister(ctx.companyId, req.query.from, req.query.to);
    res.json(data);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── M6: Banking Plus (Cheque Printing, PDC Register, Payment Advice) ───
const bankingPlusModule = require('./banking-plus.js');

// 1. Get Cheque Print Layout Coordinates
app.post('/api/bank/cheque-print/layout', auth, async (req, res) => {
  try {
    const { bankKey, payeeName, amount, date, acPayee } = req.body || {};
    const layout = bankingPlusModule.getChequePrintCoordinates(bankKey, { payeeName, amount, date, acPayee });
    res.json(layout);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 2. Post-Dated Cheques (PDC) CRUD
app.get('/api/bank/pdc', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const list = await bankingPlusModule.listPdcCheques(ctx.companyId, {
      status: req.query.status,
      type: req.query.type
    });
    res.json(list);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

app.post('/api/bank/pdc', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const doc = await bankingPlusModule.recordPdcCheque(ctx.companyId, req.body || {});
    res.json(doc);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.put('/api/bank/pdc/:id/status', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const updated = await bankingPlusModule.updatePdcStatus(ctx.companyId, req.params.id, req.body.status, req.body.notes);
    res.json(updated);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 3. Payment Advice Data
app.get('/api/bank/payment-advice/:voucherId', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const advice = await bankingPlusModule.generatePaymentAdvice(ctx.companyId, req.params.voucherId);
    res.json(advice);
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── M7: Payroll, Budgets & System Backup Routes ───
const payrollModule = require('./payroll.js');
const budgetsModule = require('./budgets.js');

// 1. Employees CRUD & List
app.get('/api/payroll/employees', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await payrollModule.listEmployees(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

app.post('/api/payroll/employees', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await payrollModule.saveEmployee(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 2. Process Monthly Salary Run
app.post('/api/payroll/process', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const result = await payrollModule.processMonthlyPayroll(ctx.companyId, {
      ...req.body,
      user: ctx.user || {}
    });
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// 3. Budgets CRUD & Variance Analysis
app.get('/api/budgets', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await budgetsModule.listBudgets(ctx.companyId));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

app.post('/api/budgets', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await budgetsModule.saveBudget(ctx.companyId, req.body || {}));
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/budgets/:id/variance', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    res.json(await budgetsModule.getBudgetVariance(ctx.companyId, req.params.id));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// 4. System Backup Export
app.get('/api/backup/export-all', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const { getCollection } = require('./db.js');
    const [vouchers, accounts, items, movements, pdcs] = await Promise.all([
      (await getCollection('vouchers')).find({ companyId: ctx.companyId }).toArray(),
      (await getCollection('accounts')).find({ companyId: ctx.companyId }).toArray(),
      (await getCollection('stockItems')).find({ companyId: ctx.companyId }).toArray(),
      (await getCollection('stock_movements')).find({ companyId: ctx.companyId }).toArray(),
      (await getCollection('pdc_cheques')).find({ companyId: ctx.companyId }).toArray()
    ]);

    const backupPayload = {
      backupDate: new Date().toISOString(),
      companyId: ctx.companyId,
      vouchers,
      accounts,
      stockItems: items,
      stockMovements: movements,
      pdcCheques: pdcs
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="QuoteDesk_Backup_${new Date().toISOString().slice(0, 10)}.json"`);
    res.send(JSON.stringify(backupPayload, null, 2));
  } catch (err) { res.status(500).json({ error: safeErrorMsg(err) }); }
});

// ─── Phase 7: Exports (Tally Prime XML & Zoho Books) & Settings ──────────
const exportsModule = require('./exports.js');

// 42. Export Tally Prime XML
app.get('/api/exports/tally/xml', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const xml = await exportsModule.generateTallyXml(ctx.companyId, req.query.from, req.query.to);
    const filename = `Tally_Prime_Export_${new Date().toISOString().slice(0, 10)}.xml`;
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(xml);
  } catch (err) {
    res.status(500).send('Error generating Tally XML: ' + err.message);
  }
});

// 43. Export Zoho Books CSV
app.get('/api/exports/zoho/csv', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const type = req.query.type || 'invoices';
    const csv = await exportsModule.generateZohoCsv(ctx.companyId, type);
    const filename = `Zoho_Books_${type}_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (err) {
    res.status(500).send('Error generating Zoho CSV: ' + err.message);
  }
});

// 44. Get Accounting Integration Setting
app.get('/api/settings/accounting-integration', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    const settings = (data.companySettings && data.companySettings[ctx.companyId]) || data.settings || {};
    res.json({ integrationMode: settings.accountingIntegrationMode || 'native' });
  } catch (err) {
    res.status(500).json({ error: safeErrorMsg(err) });
  }
});

// 45. Save Accounting Integration Setting
app.post('/api/settings/accounting-integration', auth, async (req, res) => {
  try {
    const ctx = getDocUserCtx(req);
    const data = getDb();
    data.companySettings = data.companySettings || {};
    data.companySettings[ctx.companyId] = data.companySettings[ctx.companyId] || {};
    data.companySettings[ctx.companyId].accountingIntegrationMode = req.body.integrationMode || 'native';
    saveDb(data);
    res.json({ ok: true, integrationMode: data.companySettings[ctx.companyId].accountingIntegrationMode });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── Additive Notifications Center Routes (Feature-Flagged) ──────────────
const { registerNotificationRoutes } = require('./notifications');
const notificationApi = registerNotificationRoutes(app, { auth, getDb, getClientIp, getTransporter, broadcastTenantEvent });

// ─── Additive Support Assistant Routes (Feature-Flagged) ─────────────────
const { registerSupportRoutes } = require('./support');
registerSupportRoutes(app, { auth, getDb, getClientIp, getTransporter, broadcastTenantEvent, notificationApi });

// Serve app for all other routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Initialize Cloud DB and start server
initMongo().then(() => {
  app.listen(PORT, () => console.log(`QuoteDesk running on http://localhost:${PORT}`));
}).catch(err => {
  console.error('[Startup Error]', err);
  app.listen(PORT, () => console.log(`QuoteDesk running on http://localhost:${PORT}`));
});
