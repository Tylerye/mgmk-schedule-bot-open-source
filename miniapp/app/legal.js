// The bot and Mini App show the same consent text.
export const AUTHOR_CONTACT = "your_username";

const ru = {
  about: "О боте и данных",
  consent: [
    "Для расписания бот запоминает твой Telegram ID, группу, язык и настройки",
    "Если пользуешься ДЗ, бот сохраняет задания и ссылки на файлы",
    "Бот работает в Telegram и Cloudflare за пределами Беларуси",
    "PDF с расписанием разбирает GitHub, тоже за границей",
    "Удалить данные можно в настройках профиля или командой /delete",
  ],
  agree: "Согласен",
  college: "Открыть расписание колледжа",
  remove: "Удалить мои данные",
  confirm: "Удалить профиль, настройки и ДЗ? Бот перестанет присылать сообщения",
  deleting: "Удаляем данные. Если это займет больше минуты, попробуй снова чуть позже",
  deleted: "Твои данные удалены. Сообщения и файлы в чате можно удалить в Telegram",
  privacy: { title: "Политика", updated: "Редакция от 6 декабря 2026", sections: [
    ["Что хранится", [
      "Telegram ID, группа, язык и настройки — для расписания и уведомлений",
      "Текст ДЗ и ссылки на вложения — файлы хранит Telegram",
      "Твоя оценка, если ты ее поставишь",
      "Отметки об отправке — чтобы бот не присылал одно и то же дважды",
      "В кабинете преподавателя — привязка к Telegram, в общих списках — имена участников",
    ]],
    ["Где и сколько", [
      "Telegram, Cloudflare и GitHub работают за пределами Беларуси",
      "GitHub разбирает PDF с расписанием",
      "Выполненные ДЗ чистятся после 14 дней",
      "Часть служебных записей чистится через 7–30 дней",
      "Профиль хранится, пока ты пользуешься ботом",
      "Если автообновления на паузе, профиль может удалиться после 180 дней без входа",
      "На телефоне остаются настройки, последнее расписание и открытые фото",
    ]],
    ["Удаление и связь", [
      "Открой настройки в профиле и нажми «Удалить мои данные» или отправь боту /delete",
      "Сообщения и файлы в чате можно удалить отдельно в Telegram",
      "Если ты преподаватель, можешь попросить скрыть свое имя",
      "Напиши мне в Telegram — @" + AUTHOR_CONTACT,
    ]],
  ] },
  terms: { title: "Условия использования", updated: "Редакция от 6 декабря 2026", sections: [
    [null, [
      "Бот и приложение бесплатны",
      "Поддержать автора можно по желанию",
      "Если пару перенесли или отменили, уточни у куратора",
      "Если в ДЗ что-то не то — напиши мне, уберу",
    ]],
  ] },
};

const en = {
  about: "About the bot and your data",
  consent: [
    "The bot saves your Telegram ID, group, language and settings for your timetable",
    "If you use homework, the bot saves your tasks and links to files",
    "The bot runs on Telegram and Cloudflare outside Belarus",
    "GitHub processes the timetable PDFs outside Belarus",
    "Delete your data in your profile settings or send /delete",
  ],
  agree: "I agree",
  college: "Open the college timetable",
  remove: "Delete my data",
  confirm: "Delete your profile, settings and homework? Messages from the bot will stop",
  deleting: "We’re deleting your data. If it takes more than a minute, try again shortly",
  deleted: "Your data was deleted. You can delete messages and files from the chat in Telegram",
  privacy: { title: "Privacy policy", updated: "Version of 6 December 2026", sections: [
    ["What’s stored", [
      "Telegram ID, group, language and settings for your timetable and alerts",
      "Homework text and attachment links — Telegram keeps the files",
      "Your rating if you leave one",
      "Delivery records so the bot doesn’t send the same message twice",
      "Telegram links for teacher accounts and names in group lists",
    ]],
    ["Where and for how long", [
      "Telegram, Cloudflare and GitHub operate outside Belarus",
      "GitHub processes the timetable PDFs",
      "Completed homework is cleared after 14 days",
      "Some service records are cleared after 7–30 days",
      "Your profile stays saved while you use the bot",
      "If updates are paused, your profile may be deleted after 180 days without use",
      "Your phone keeps settings, the last timetable and photos you opened",
    ]],
    ["Deletion and contact", [
      "Open settings in your profile and tap Delete my data, or send /delete to the bot",
      "You can delete chat messages and files separately in Telegram",
      "If you teach at the college, you can ask me to hide your name",
      "Message me on Telegram — @" + AUTHOR_CONTACT,
    ]],
  ] },
  terms: { title: "Terms of use", updated: "Version of 6 December 2026", sections: [
    [null, [
      "The bot and app are free",
      "You can support the author if you want to",
      "If a class moves or is cancelled, check with your tutor",
      "If something's wrong with a homework item, message me and I'll remove it",
    ]],
  ] },
};

export const legalWords = lang => lang === "en" ? en : ru;
export const legal = (lang, kind) => legalWords(lang)[kind];
