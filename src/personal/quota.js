// Per-subsystem allocation, not an increase to Cloudflare's account allowance.
// Cap this Worker at 73k of the account's 100k writes.
export function personalQuota(env = {}) {
  const written = Number(env.PERSONAL_DAILY_WRITES ?? 28000);
  const background = Number(env.PERSONAL_BACKGROUND_WRITES ?? 22000);
  const source = Number(env.PERSONAL_SOURCE_WRITES ?? 26000);
  if (![written, background, source].every(Number.isSafeInteger)
    || background < 1000 || background >= source || source >= written || written > 73000)
    throw new Error('Invalid personal quota allocation');
  return { written, background, source };
}

export const manualJobsOnly = mode => mode === 'normal' ? '' : " AND (kind='unpin' OR (kind<>'commands' AND json_extract(payload,'$.manual')=1))";

export const commandsWhenIdle = job => " AND (" + job + ".kind<>'commands' OR ("
  + "NOT EXISTS(SELECT 1 FROM inbox i WHERE i.user_id=" + job + ".user_id AND i.status='pending') "
  + "AND NOT EXISTS(SELECT 1 FROM jobs m WHERE m.user_id=" + job + ".user_id AND m.status='pending' "
  + "AND m.kind<>'commands' AND json_extract(m.payload,'$.manual')=1)))";
