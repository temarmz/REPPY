type User = { id: string; email?: string; phone?: string; phone_confirmed_at?: string }
type UserResponse = { data: { user: User | null }; error: unknown }
type Admin = {
  getUserById(id: string): Promise<UserResponse>
  updateUserById(id: string, attributes: { email: string; email_confirm: true }): Promise<UserResponse>
  generateLink(params: { type: 'magiclink'; email: string }): Promise<{
    data: { user: User | null; properties: { hashed_token: string } | null }
    error: unknown
  }>
}

// Called only after Telegram verification and server-side identity resolution.
export async function telegramSession(admin: Admin, userId: string) {
  const { data, error } = await admin.getUserById(userId)
  if (error || data.user?.id !== userId) throw new Error('Auth account unavailable')
  let email = data.user.email
  if (!email) {
    // A phone-first user can link Telegram from Profile. Give the same UUID
    // an internal address once, so the usual token exchange also works here.
    if (!data.user.phone || !data.user.phone_confirmed_at) throw new Error('Missing verified identity')
    email = `phone-${userId}@users.reppy.invalid`
    const updated = await admin.updateUserById(userId, { email, email_confirm: true })
    if (updated.error || updated.data.user?.id !== userId || updated.data.user.email !== email) {
      throw new Error('Internal address unavailable')
    }
  }
  const link = await admin.generateLink({ type: 'magiclink', email })
  if (link.error || link.data.user?.id !== userId || !link.data.properties?.hashed_token) {
    throw new Error('Auth session unavailable')
  }
  return { tokenHash: link.data.properties.hashed_token }
}
