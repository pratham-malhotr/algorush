import nodemailer, { type Transporter } from 'nodemailer'
import { clientAddress, consume, tooMany } from './rateLimit'

const minute = 60_000
const day = 24 * 60 * minute
/** Per address, so nobody can use the sign-up form to flood a stranger. */
const recipientLimits = [{ name: 'email-short', limit: 3, windowMs: 15 * minute }, { name: 'email-day', limit: 8, windowMs: day }]
/** Together below Gmail's 500 a day. Resets have their own share, so a rush of sign-ups cannot block account recovery. */
const totalLimits = { confirm: { name: 'email-confirm', limit: 320, windowMs: day }, reset: { name: 'email-reset', limit: 120, windowMs: day } }
type EmailKind = keyof typeof totalLimits
const spentUntil: Partial<Record<EmailKind, number>> = {}

let current: { key: string; transport: Transporter } | undefined

export const emailConfigured = () => !!(process.env.SMTP_USER && process.env.SMTP_PASSWORD)

function transport() {
  const { SMTP_HOST = 'smtp.gmail.com', SMTP_PORT = '465', SMTP_USER, SMTP_PASSWORD = '' } = process.env
  const key = JSON.stringify([SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD])
  if (current?.key !== key) {
    const port = Number(SMTP_PORT)
    current?.transport.close()
    current = {
      key,
      transport: nodemailer.createTransport({
        host: SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465,
        // Google shows app passwords in groups of four with spaces.
        auth: { user: SMTP_USER, pass: SMTP_PASSWORD.replace(/\s+/g, '') },
        connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
      }),
    }
  }
  return current.transport
}

const escape = (value: string) => value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`)

/** One household or office holds a whole IPv6 /48, so it counts as one caller here. */
const network = (address: string) => address.includes('::/64') ? address.split(':').slice(0, 3).join(':') + '::/48' : address

/** Counts a request that may send an email against its caller. Says so when the site cannot send any more today. */
export async function allowEmailRequest(request: Request, kind: EmailKind): Promise<Response | undefined> {
  const caller = network(clientAddress(request))
  // Without a trusted address every visitor looks the same, so the limit has to fit all of them.
  const own = await consume({ name: 'email-caller', limit: caller === 'unknown' ? 100 : 10, windowMs: day }, caller)
  if (!own.allowed) return tooMany(own.retryAfter, 'Too many account emails were requested from your network today. Try again tomorrow.')
  const wait = (spentUntil[kind] ?? 0) - Date.now()
  if (wait > 0) return tooMany(Math.ceil(wait / 1_000), 'We cannot send more emails today. Please try again tomorrow.')
}

/** Sends one message. Problems are logged without the address or the link, and never shown to the person signing up. */
export async function sendEmail({ kind, to, subject, intro, action, url, note }: { kind: EmailKind; to: string; subject: string; intro: string; action: string; url: string; note: string }) {
  if (!emailConfigured()) return false
  for (const rule of recipientLimits) if (!(await consume(rule, to.toLowerCase())).allowed) return false
  // Counted last, so only messages that are really sent use up the day's share.
  const total = await consume(totalLimits[kind], 'all')
  if (!total.allowed) {
    spentUntil[kind] = Date.now() + total.retryAfter * 1_000
    console.error(`The daily limit for ${kind} emails was reached.`)
    return false
  }
  try {
    await transport().sendMail({
      from: { name: 'AlgoText', address: process.env.EMAIL_FROM || process.env.SMTP_USER! }, to: { name: '', address: to }, subject,
      text: `${intro}\n\n${action}: ${url}\n\n${note}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111827;max-width:480px">
<p>${escape(intro)}</p>
<p><a href="${escape(url)}" style="display:inline-block;background:#2563eb;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold">${escape(action)}</a></p>
<p style="color:#6b7280;font-size:13px">${escape(note)}</p>
</div>`,
    })
    return true
  } catch (error) {
    console.error('An account email could not be sent.', (error as { code?: string }).code ?? 'UNKNOWN')
    return false
  }
}
