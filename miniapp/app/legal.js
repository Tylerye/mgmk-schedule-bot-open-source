// Keep the facts in sync with "О боте и данных" in src/personal/view.js.
export const AUTHOR_CONTACT = "your_username";

const ru = {
  unofficial: "Неофициальный бот расписания МГМК. Официальное расписание публикует колледж",
  consent: "Бот хранит твой Telegram ID, группу, язык и настройки, чтобы показывать расписание. Если пользуешься ДЗ, бот сохраняет и его",
  hosting: "Бот работает в Telegram и Cloudflare за пределами Беларуси. GitHub обрабатывает PDF колледжа",
  age: "Если тебе меньше 16, спроси разрешения у родителей",
  agree: "Согласен",
  college: "Открыть расписание колледжа",
  remove: "Удалить мои данные",
  confirm: "Удалить профиль, настройки и ДЗ? Бот перестанет присылать сообщения",
  deleting: "Удаляем данные. Если это займет больше минуты, попробуй снова чуть позже",
  deleted: "Твои данные удалены. Сообщения и файлы в чате можно удалить в Telegram",
  rules: "Загружай свои материалы или те, которыми тебе разрешили поделиться. Не загружай чужие личные данные и запрещенные файлы",
  privacy: { title: "Политика", updated: "Редакция 1", sections: [
    [null, ["За данные отвечает автор бота — @" + AUTHOR_CONTACT, "Ты можешь пользоваться расписанием бесплатно"]],
    ["Что и зачем хранит бот", [
      "Telegram ID, группу, язык и настройки — для расписания и уведомлений",
      "ДЗ и ссылки на вложения — чтобы ты мог их открыть. Файлы хранит Telegram",
      "Оценки, если ты их ставишь, и служебные отметки, чтобы сообщения не приходили дважды",
      "В кабинете преподавателя сохраняется привязка к Telegram. Бот может хранить имена участников общих объявлений и списков",
    ]],
    ["Где и сколько", [
      "Бот работает в Telegram и Cloudflare за пределами Беларуси. GitHub обрабатывает PDF колледжа",
      "Завершенные входящие действия хранятся до очистки после 14 дней, часть служебной очереди — после 30 дней",
      "Выполненные ДЗ очищаются при обслуживании после 14 дней. Данные профиля хранятся, пока ты пользуешься ботом",
      "Приостановленные профили могут удаляться после 180 дней без входа. Квитанции рассылок и неопределенных отправок сохраняются для защиты от повторов",
      "На телефоне приложение кеширует расписание, настройки и открытые фото",
    ]],
    ["Данные и связь", [
      "Чтобы отозвать согласие и удалить данные бота, нажми «Удалить мои данные» в Профиле или отправь /delete. Сообщения и файлы в чате удаляются отдельно в Telegram",
      "Преподаватель может попросить скрыть свое имя. Вопросы и жалобы на ДЗ — через «Написать автору» или @" + AUTHOR_CONTACT,
    ]],
  ] },
  terms: { title: "Условия использования", updated: "Редакция 1", sections: [
    [null, ["Бот, Mini App и все функции бесплатны. Поддержка автора добровольная"]],
    ["Расписание", ["Официальное расписание публикует колледж. Если пара перенесена или отменена, уточни у куратора"]],
    ["Домашние задания", ["Загружай свои материалы или те, которыми тебе разрешили поделиться",
      "Не загружай чужие личные данные, вредоносные или запрещенные файлы", "Жалобы — через «Написать автору» или @" + AUTHOR_CONTACT]],
  ] },
};

const en = {
  unofficial: "Unofficial МГМК timetable bot. The college publishes the official timetable",
  consent: "The bot stores your Telegram ID, group, language and settings to show your timetable. It saves homework if you use it",
  hosting: "The bot runs on Telegram and Cloudflare outside Belarus. GitHub processes the college PDFs",
  age: "If you’re under 16, ask your parents for permission",
  agree: "I agree",
  college: "Open the college timetable",
  remove: "Delete my data",
  confirm: "Delete your profile, settings and homework? Messages from the bot will stop",
  deleting: "We’re deleting your data. If it takes more than a minute, try again shortly",
  deleted: "Your data was deleted. You can delete messages and files from the chat in Telegram",
  rules: "Upload your own work or material you have permission to share. Don’t upload other people’s personal data or illegal files",
  privacy: { title: "Privacy policy", updated: "Version 1", sections: [
    [null, ["The bot’s author handles your data — @" + AUTHOR_CONTACT, "You can use the timetable for free"]],
    ["What the bot stores and why", [
      "Your Telegram ID, group, language and settings for your timetable and notifications",
      "Homework and attachment references so you can open them. Telegram stores the files",
      "Ratings you leave and delivery records that help prevent duplicate messages",
      "Teacher accounts store a Telegram link. The bot may store participants’ names for group announcements and lists",
    ]],
    ["Where and for how long", [
      "The bot runs on Telegram and Cloudflare outside Belarus. GitHub processes the college PDFs",
      "Finished incoming actions are cleared after 14 days. Some service records are cleared after 30 days",
      "Completed homework is cleared during maintenance after 14 days. Your profile is kept while you use the bot",
      "Paused profiles may be deleted after 180 days without use. Broadcast receipts and unconfirmed sends are kept to prevent repeats",
      "The app caches your timetable, settings and opened photos on your phone",
    ]],
    ["Your data and contact", [
      "To withdraw consent and delete the bot’s data, tap Delete my data in Profile or send /delete. Delete messages and files from the chat separately in Telegram",
      "Teachers can ask the author to hide their name. For questions or homework reports, tap Message the author or contact @" + AUTHOR_CONTACT,
    ]],
  ] },
  terms: { title: "Terms of use", updated: "Version 1", sections: [
    [null, ["The bot, Mini App and all features are free. Supporting the author is optional"]],
    ["Timetable", ["The college publishes the official timetable. If a class moves or is cancelled, check with your tutor"]],
    ["Homework", ["Upload your own work or material you have permission to share",
      "Don’t upload other people’s personal data, harmful files or illegal content", "To report a file, tap Message the author or contact @" + AUTHOR_CONTACT]],
  ] },
};

export const legalWords = lang => lang === "en" ? en : ru;
export const legal = (lang, kind) => legalWords(lang)[kind];
