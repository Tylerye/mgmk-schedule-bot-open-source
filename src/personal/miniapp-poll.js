export const miniAppCampaign = "miniapp-v17";
export const miniAppReminderCampaign = miniAppCampaign + ':reminder';

export function miniAppNotice(language, choice, { reminder = false } = {}) {
  const en = language === "en";
  const text = reminder ? (en
    ? '<b>МГМК · Mini App</b>\n\nA quick poll reminder\nWould you use a Telegram Mini App for your timetable and homework?'
    : '<b>МГМК · Мини-приложение</b>\n\nКороткое напоминание про опрос\nПользовался бы ты мини-приложением в Telegram для расписания и домашки?')
    : en
    ? "<b>МГМК · V1.7</b>\n\nMy homework shows the subject and date at a glance\nTap a subject to open the assignment\n\nFrom 16:30 Minsk time on Saturdays, the weekly view shows the coming school week\n\nWe also fixed the missing emoji in the pinned timetable\n\n<b>Would you use a Telegram Mini App for your timetable and homework?</b>"
    : "<b>МГМК · Обновление 1.7</b>\n\nВ «Мое ДЗ» теперь сразу видно предмет и дату\nНажми на нужный предмет, чтобы открыть задание\n\nС субботы после 16:30 по Минску кнопка «На неделю» показывает план на следующую учебную неделю\n\nЕще поправили эмодзи, которые пропадали в закрепе\n\n<b>Хочешь мини-приложение в Telegram для расписания и домашки?</b>";
  const yes = en ? "Yes" : "Да", no = en ? "No" : "Нет";
  return {
    text: text + "\n" + (choice
      ? (en ? "Your vote · " : "Твой голос · ") + (choice === "yes" ? yes : no)
      : (en ? "The bot author can see how you voted" : "Автор бота увидит, какой вариант ты выбрал")),
    keyboard: { inline_keyboard: choice ? [] : [[
      { text: yes, callback_data: "personal:miniapp:yes" },
      { text: no, callback_data: "personal:miniapp:no" },
    ]] },
  };
}
