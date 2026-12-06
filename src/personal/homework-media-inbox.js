import { homeworkMediaLimits } from "./homework-media.js";

const draftMedia = "COALESCE(json_extract(s.value,'$.draft.media'),json_array())";
const draftAlbums = "COALESCE(json_extract(s.value,'$.draft.albums'),json_array())";
const albumSeen = `EXISTS(SELECT 1 FROM json_each(${draftAlbums}) WHERE value=?4)`;
const activeDraft = "s.key=?1 AND json_extract(s.value,'$.draft.until')>?2 "
  + "AND json_extract(s.value,'$.draft.promptUpdate')<?3 "
  + "AND COALESCE(json_extract(s.value,'$.draft.editMode'),'new') IN ('new','media') "
  + "AND (json_extract(s.value,'$.draft.edit') IS NULL OR json_extract(s.value,'$.draft.editMode')='media') "
  + "AND EXISTS(SELECT 1 FROM users u WHERE u.user_id=?5 AND u.group_id=json_extract(s.value,'$.draft.group'))";
const locked = "EXISTS(SELECT 1 FROM locks WHERE user_id=?5 AND expires_at>?2)";
const uniqueFile = `NOT EXISTS(SELECT 1 FROM json_each(${draftMedia}) WHERE json_extract(value,'$.u')=?9)
  AND NOT EXISTS(SELECT 1 FROM json_each(s.value,'$.items') i, json_each(i.value,'$.media') m
  WHERE json_extract(i.value,'$.id')=json_extract(s.value,'$.draft.edit') AND json_extract(m.value,'$.u')=?9)`;
const room = `(SELECT count(*) FROM json_each(${draftMedia}) WHERE json_extract(value,'$.t')=?10)
  + (SELECT count(*) FROM json_each(s.value,'$.items') i, json_each(i.value,'$.media') m
     WHERE json_extract(i.value,'$.id')=json_extract(s.value,'$.draft.edit') AND json_extract(m.value,'$.t')=?10)<?11
  AND json_array_length(${draftMedia})
    + (SELECT COALESCE(sum(json_array_length(i.value,'$.media')),0) FROM json_each(s.value,'$.items') i)<${homeworkMediaLimits.total}`;
// Reserve the full album once, covering its later append requests without a
// budget write for each webhook. The input limits bound every reservation.
const requestAllowance = "CASE WHEN ?4 IS NULL THEN 1 ELSE 20 END";
const readAllowance = "CASE WHEN ?4 IS NULL THEN 600 ELSE 900 END";
const withinBudget = `NOT EXISTS(SELECT 1 FROM budgets WHERE day=?12
  AND (requests+(${requestAllowance})>=?13 OR rows_read+(${readAllowance})>=?14 OR rows_written+4+(${requestAllowance})>=?15))`;
const hasRoomOrNotice = `(${room} OR COALESCE(json_extract(s.value,'$.draft.mediaTrimmed'),0)=0)`;

export async function enqueueHomeworkMedia(store, update, now) {
  const { userId, update_id: id, media, mediaGroup = null, caption } = update;
  const waiting = { update_id: id, userId, action: update.action, ...(mediaGroup ? { mediaGroup } : {}) };
  const eligible = `${activeDraft} AND NOT ${locked} AND ${uniqueFile}`
    + (update.requirePrivacy ? " AND EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=?5 AND deleting=0)" : "");
  const ms = now.getTime(), day = now.toISOString().slice(0, 10);
  const args = ["homework:" + userId, ms, id, mediaGroup, userId, JSON.stringify(waiting), JSON.stringify(media),
    caption, media.u, media.t, homeworkMediaLimits[media.t], day, ...store.budgetLimits()];
  const inserted = `INSERT OR IGNORE INTO inbox(update_id,user_id,payload,received_at)
    SELECT ?3,?5,json_set(?6,'$.mediaPrompt',json_extract(s.value,'$.draft.promptUpdate')),?2
    FROM settings s WHERE ${eligible} AND ${hasRoomOrNotice} AND NOT ${albumSeen} AND ${withinBudget}
    AND NOT EXISTS(SELECT 1 FROM inbox WHERE status='pending' LIMIT 1 OFFSET 499)
    AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=?5 AND status='pending' LIMIT 1 OFFSET 4)
    AND (SELECT rows FROM security_storage_counts WHERE name='inbox')<100000`;
  const append = `UPDATE settings AS s SET value=json_set(value,
    '$.draft.media',json(CASE WHEN ${room} THEN json_insert(${draftMedia},'$[#]',json(?7)) ELSE ${draftMedia} END),
    '$.draft.id',COALESCE(json_extract(value,'$.draft.id'),?3),
    '$.draft.caption',COALESCE(NULLIF(json_extract(value,'$.draft.caption'),''),?8),
    '$.draft.albums',json(CASE WHEN ?4 IS NOT NULL AND NOT ${albumSeen}
      THEN json_insert(${draftAlbums},'$[#]',?4) ELSE ${draftAlbums} END),
    '$.draft.mediaTrimmed',CASE WHEN ${room} THEN COALESCE(json_extract(value,'$.draft.mediaTrimmed'),0) ELSE 1 END)
    WHERE ${eligible} AND ${hasRoomOrNotice} AND (changes()>0 OR ${albumSeen})`;
  const account = `INSERT INTO budgets(day,requests,rows_read,rows_written)
    SELECT ?1,(${requestAllowance}),(${readAllowance}),4+(${requestAllowance})
      FROM inbox WHERE update_id=?2 AND received_at=?3 AND changes()>0
    ON CONFLICT(day) DO UPDATE SET requests=requests+excluded.requests,
    rows_read=rows_read+excluded.rows_read,rows_written=rows_written+excluded.rows_written`;
  const [inbox, settings] = await store.batch([[inserted, ...args], [append, ...args.slice(0, 11)], [account, day, id, ms, mediaGroup]]);
  if (settings.meta.changes > 0) return { queued: inbox.meta.changes > 0 };
  // An ordinary save/cleanup holds the same user lock. Ask Telegram to retry
  // a racing update instead of letting that save overwrite a concurrent append.
  const busy = await store.first(`SELECT 1 FROM settings s WHERE ${activeDraft} AND ${locked}`,
    ...args.slice(0, 5));
  return { busy: Boolean(busy), queued: false };
}
