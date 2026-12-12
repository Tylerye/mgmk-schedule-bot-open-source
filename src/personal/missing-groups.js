import { dayKey } from '../dates.js';
import { jobConflictUpdate } from './store.js';

// One recoverable fanout item per PDF, after the ordinary group cursors.
// Its key also identifies the UTC D1 budget day without a separate counter.
export const missingFanoutPrefix = '!missing:';
const dailyRows = 600;
const publicationRows = 12;
const recipientRows = 20;
const maxRecipients = Math.floor((dailyRows - publicationRows) / recipientRows);

const audience = "SELECT u.user_id,u.group_id,u.epoch FROM publication p CROSS JOIN users u "
  + "WHERE u.paused=0 AND u.blocked=0 AND u.group_id IS NOT NULL AND p.weekday<>'sunday' "
  + "AND NOT EXISTS(SELECT 1 FROM snapshots s WHERE s.dataset_id=p.dataset_id AND s.group_id=u.group_id) "
  + "AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.user_id=u.user_id AND c.group_id=u.group_id AND c.date=p.date AND json_array_length(c.parts)>0) "
  + "AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.id=CAST(u.user_id AS TEXT)||':card:'||p.date "
  + "AND (j.status='uncertain' OR json_extract(j.payload,'$.missingNotice') IS NOT NULL)) "
  + "AND (EXISTS(SELECT 1 FROM snapshots s WHERE s.dataset_id=(SELECT a.dataset_id FROM active_versions a "
  + "WHERE a.date<p.date ORDER BY a.date DESC LIMIT 1) AND s.group_id=u.group_id) "
  + "OR EXISTS(SELECT 1 FROM settings m JOIN settings g ON g.key='weekly:'||u.group_id "
  + "WHERE m.key='weekly:manifest' AND json_extract(m.value,'$.effectiveFrom')<=p.date "
  + "AND EXISTS(SELECT 1 FROM json_each(m.value,'$.groups') WHERE value=u.group_id) "
  + "AND (json_array_length(g.value,'$.days.'||p.weekday||'.lessons')>0 "
  + "OR json_array_length(g.value,'$.days.'||p.weekday||'.hours')>0)))";

const publication = 'WITH publication(dataset_id,date,weekday,budget_day,queue_group) AS (VALUES(?,?,?,?,?)) ';
const releaseCost = `(${publicationRows}*(SELECT COUNT(*) FROM fanout WHERE group_id=p.queue_group))`;
const noticeCost = `(${recipientRows}*(SELECT COUNT(*) FROM jobs j WHERE j.kind='card' `
  + "AND json_extract(j.payload,'$.missingNotice.day')=p.budget_day))";

export function missingFanoutStatement(dataset, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  return [publication + 'INSERT OR IGNORE INTO fanout(dataset_id,group_id) SELECT p.dataset_id,p.queue_group FROM publication p '
    + 'WHERE NOT EXISTS(SELECT 1 FROM active_versions a WHERE a.date=p.date AND a.generation>=?) '
    // A reparse with the same roster must not start a new omission campaign.
    // Preserve unfinished work if a newer generation supersedes its cursor.
    + "AND NOT EXISTS(SELECT 1 FROM active_versions a JOIN datasets old ON old.id=a.dataset_id "
    + "WHERE a.date=p.date AND old.expected_count=? "
    + "AND NOT EXISTS(SELECT 1 FROM snapshots s WHERE s.dataset_id=p.dataset_id AND NOT EXISTS("
    + "SELECT 1 FROM snapshots prev WHERE prev.dataset_id=a.dataset_id AND prev.group_id=s.group_id)) "
    + "AND NOT EXISTS(SELECT 1 FROM fanout f WHERE f.dataset_id=a.dataset_id AND f.status='pending' AND f.group_id GLOB '!missing:*')) "
    + `AND EXISTS(${audience}) AND ${dailyRows}-${releaseCost}-${noticeCost}>=${publicationRows + recipientRows}`,
    dataset.id, dataset.date, dayKey(dataset.date), day, missingFanoutPrefix + day, dataset.generation, dataset.expected_count];
}

export async function enqueueMissingFanout(store, event, due) {
  const day = event.group_id.slice(missingFanoutPrefix.length);
  const args = [event.dataset_id, event.date, dayKey(event.date), day, event.group_id];
  const pending = "EXISTS(SELECT 1 FROM fanout f JOIN active_versions a ON a.dataset_id=f.dataset_id AND a.date=p.date "
    + "WHERE f.dataset_id=p.dataset_id AND f.group_id=p.queue_group AND f.status='pending')";
  const recipients = `${audience} AND ${pending} ORDER BY u.user_id LIMIT `
    + `(SELECT MAX(0,(${dailyRows}-${releaseCost}-${noticeCost})/${recipientRows}) FROM publication p)`;
  await store.batch([
    [publication + `UPDATE job_revision_sequence SET value=value+${maxRecipients} WHERE id=1 AND EXISTS(${recipients})`, ...args],
    [publication + 'INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload,revision) '
      + "SELECT CAST(u.user_id AS TEXT)||':card:'||p.date,u.user_id,u.epoch,'card',p.date,2,?, "
      + "json_object('missingNotice',json_object('group',u.group_id,'day',p.budget_day)),"
      + `(SELECT value FROM job_revision_sequence WHERE id=1)-${maxRecipients}+ROW_NUMBER() OVER (ORDER BY u.user_id) `
      + `FROM (${recipients}) u CROSS JOIN publication p WHERE 1 ` + jobConflictUpdate({ publication: true }), ...args, due],
    ["UPDATE fanout SET status='done' WHERE dataset_id=? AND group_id=? AND status='pending'", event.dataset_id, event.group_id],
  ]);
}

const ruMonths = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const enMonths = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function missingGroupText(user, date) {
  const [, month, day] = date.split('-').map(Number);
  if (user.language === 'en')
    return `The college’s timetable PDF for ${enMonths[month - 1]} ${day} doesn’t list group ${user.group_id}\n\nYou might still have classes. Check with your group adviser or class representative\n\nIf the college adds your group to the PDF, I’ll update this message`;
  return `В PDF колледжа на ${day} ${ruMonths[month - 1]} нет расписания для группы ${user.group_id}\n\nПары все еще могут быть. Лучше уточни у куратора или старосты\n\nЕсли колледж добавит группу в PDF, я обновлю это сообщение`;
}
