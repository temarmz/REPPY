// Supabase's default dump excludes custom DDL attached to managed schemas.
// A backup can also come from a project still awaiting the email migration.
export function extractPlatformHooks(sql, { emailLink = false } = {}) {
  const trigger = sql.match(/CREATE (?:OR REPLACE )?TRIGGER "on_auth_user_created"[^;]+;/g) ?? [];
  const guard = sql.match(/CREATE (?:OR REPLACE )?TRIGGER "guard_first_email_link"[^;]+;/g) ?? [];
  if (guard.length > 1 || (emailLink && !guard.length)) throw new Error('Expected REPPY email link guard');
  const policies = sql.match(/CREATE POLICY "instruction_videos_storage_(?:read|create|update|delete)"[^;]+;/g) ?? [];
  if (trigger.length !== 1 || policies.length !== 4) throw new Error('Expected REPPY Auth trigger and four Storage policies');
  return '-- App-owned hooks on managed Supabase schemas; apply after schema.sql.\n' + [...trigger, ...guard, ...policies].join('\n\n') + '\n';
}
