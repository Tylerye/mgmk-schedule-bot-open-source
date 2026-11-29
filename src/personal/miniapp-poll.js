export const miniAppCampaign = "miniapp-v17";

export function miniAppNotice(language, choice) {
  const en = language === "en";
  const text = en
    ? "<b>МГМК · V1.7</b>\n\nMy homework now shows subjects and dates. Tap one to read the assignment. From Saturday evening you can open next week’s plan. We also fixed missing emoji in the pinned timetable.\n\nTap /start to reopen the menu.\n\n<b>Would you use a Telegram Mini App for your timetable and homework?</b>"
    : "<b>МГМК · Обновление 1.7</b>\n\nВ «Мое ДЗ» теперь видны предметы и даты. Нажми на предмет, чтобы прочитать задание. С вечера субботы уже можно открыть план на следующую неделю. Еще поправили эмодзи в закрепе.\n\nЧтобы заново открыть меню, нажми /start.\n\n<b>Хочешь мини-приложение в Telegram, где можно смотреть расписание и вести ДЗ?</b>";
  const yes = en ? "Yes" : "Да", no = en ? "No" : "Нет";
  return {
    text: text + "\n\n" + (choice
      ? (en ? "Your vote · " : "Твой голос · ") + (choice === "yes" ? yes : no)
      : (en ? "The author can see how you voted." : "Автор видит, кто как проголосовал.")),
    keyboard: { inline_keyboard: choice ? [] : [[
      { text: yes, callback_data: "personal:miniapp:yes" },
      { text: no, callback_data: "personal:miniapp:no" },
    ]] },
  };
}

export async function miniAppStatus(store, page) {
  const range = " FROM settings WHERE key>=? AND key<?";
  const bounds = [miniAppCampaign + ":", miniAppCampaign + ";"];
  const counts = await store.first("SELECT COUNT(*) total, SUM(value=?) yes" + range, JSON.stringify("yes"), ...bounds);
  const size = 20, pages = Math.max(1, Math.ceil(counts.total / size));
  const current = Math.min(Math.max(1, page), pages);
  const heading = "\n\nМини-приложение · Да " + (counts.yes ?? 0) + " · Нет " + (counts.total - (counts.yes ?? 0));
  if (!counts.total) return heading;
  const rows = await store.all("SELECT key,value" + range + " ORDER BY key LIMIT ? OFFSET ?", ...bounds, size, (current - 1) * size);
  const entries = rows.map(row => row.key.slice(miniAppCampaign.length + 1) + " · " + (JSON.parse(row.value) === "yes" ? "Да" : "Нет"));
  return [heading, ...entries, ...(current < pages ? ["Дальше · /status " + (current + 1)] : [])].join("\n");
}
