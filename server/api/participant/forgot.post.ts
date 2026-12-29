import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { useDb, schema } from '../../database/client'
import { forgotSchema } from '../../utils/validation'
import { sendMail, resetEmail } from '../../utils/email'
import { staffCanSignIn, STAFF_RESET_TTL_MS } from '../../utils/staff'

// Public form endpoint — full anti-spam contract + no account enumeration:
// the response is identical whether or not the email exists.
//
// Serves main admins and judges as well as participants: /login is one door for
// all of them and its "Forgot password?" link lands here every time. Moderators and
// volunteers are deliberately left out: an admin resets those from the console
// (/admin/moderators, /admin/volunteers).
export default defineEventHandler(async (event) => {
  assertRateLimit(event, { bucket: 'participant-forgot', max: 20, windowMs: 60 * 60 * 1000 })

  const body = await readValidatedBody(event, forgotSchema.parse)

  if (body.website !== '') return { ok: true } // honeypot

  const renderedAt = Number(body.formToken)
  if (!Number.isFinite(renderedAt) || Date.now() - renderedAt < 3000) {
    throw createError({ statusCode: 400, statusMessage: 'Submission rejected. Please try again.' })
  }

  const db = useDb()

  // Same precedence as /api/auth/login: admin, then judge, then participant.
  // The current password keeps working until the link is actually used.
  const staff = await db.select().from(schema.admins).where(eq(schema.admins.email, body.email)).get()
  if (staff?.role === 'admin' && staffCanSignIn(staff)) {
    const resetToken = randomBytes(32).toString('hex')
    await db
      .update(schema.admins)
      .set({ inviteToken: resetToken, inviteExpires: new Date(Date.now() + STAFF_RESET_TTL_MS).toISOString() })
      .where(eq(schema.admins.id, staff.id))
    await sendMail({ to: staff.email, ...resetEmail({ name: staff.name, resetToken, kind: 'staff' }) })
    return { ok: true }
  }

  const judge = await db.select().from(schema.judgeAccounts).where(eq(schema.judgeAccounts.email, body.email)).get()
  if (judge && judge.status === 'active') {
    const resetToken = randomBytes(32).toString('hex')
    const resetExpires = new Date(Date.now() + 60 * 60 * 1000).toISOString() // 1h
    await db.update(schema.judgeAccounts).set({ resetToken, resetExpires }).where(eq(schema.judgeAccounts.id, judge.id))
    await sendMail({ to: judge.email, ...resetEmail({ name: judge.fullName, resetToken, kind: 'judge' }) })
    return { ok: true }
  }

  const account = await db
    .select()
    .from(schema.participantAccounts)
    .where(eq(schema.participantAccounts.email, body.email))
    .get()

  if (account && account.status === 'active') {
    const resetToken = randomBytes(32).toString('hex')
    const resetExpires = new Date(Date.now() + 60 * 60 * 1000).toISOString() // 1h
    await db
      .update(schema.participantAccounts)
      .set({ resetToken, resetExpires })
      .where(eq(schema.participantAccounts.id, account.id))
    await sendMail({ to: account.email, ...resetEmail({ name: account.fullName, resetToken }) })
  }

  return { ok: true }
})
