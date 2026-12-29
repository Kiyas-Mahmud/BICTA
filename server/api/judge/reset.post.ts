import bcrypt from 'bcryptjs'
import { eq } from 'drizzle-orm'
import { useDb, schema } from '../../database/client'
import { setPasswordSchema } from '../../utils/validation'

// Judge password reset: single-use, expiring token from the reset email that
// /api/participant/forgot sends. Mirrors server/api/participant/reset.post.ts.
export default defineEventHandler(async (event) => {
  assertRateLimit(event, { bucket: 'judge-reset', max: 30, windowMs: 60 * 60 * 1000 })

  const body = await readValidatedBody(event, setPasswordSchema.parse)
  const db = useDb()

  const account = await db
    .select()
    .from(schema.judgeAccounts)
    .where(eq(schema.judgeAccounts.resetToken, body.token))
    .get()

  const expired = !account?.resetExpires || new Date(account.resetExpires) < new Date()
  if (!account || expired) {
    throw createError({ statusCode: 400, statusMessage: 'This link is invalid or has expired.' })
  }

  const passwordHash = await bcrypt.hash(body.password, 12)
  await db
    .update(schema.judgeAccounts)
    .set({ passwordHash, resetToken: null, resetExpires: null })
    .where(eq(schema.judgeAccounts.id, account.id))

  await setUserSession(event, {
    judge: { id: account.id, personId: account.personId, fullName: account.fullName, email: account.email },
  })

  return { ok: true }
})
