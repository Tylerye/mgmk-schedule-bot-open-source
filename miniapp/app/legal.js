// Privacy policy and terms of the bot and the app. They repeat the facts of
// "О боте и данных" in the bot; change both together.
// The same author contact as AUTHOR_USERNAME in src/personal/view.js.
export const AUTHOR_CONTACT = "your_username";

const ru = {
  privacy: {
    title: "Политика конфиденциальности",
    updated: "Редакция от 6 декабря 2026",
    sections: [
      [null, [
        "Бот и приложение показывают расписание МГМК и помогают вести домашние задания",
        "Здесь написано, какие данные они хранят и зачем",
      ]],
      ["Что хранится", [
        "Твой Telegram ID, группа, язык и настройки: звук, замены, закреп, пауза",
        "Отметки о доставке: какие карточки расписания уже пришли и какое сообщение закреплено",
        "Записанные ДЗ: предмет, текст, срок и отметка о выполнении",
        "Ссылки на фото и файлы ДЗ. Сами файлы хранит Telegram",
        "Оценка бота, если ты ее поставишь",
      ]],
      ["Что не хранится", [
        "История переписки, имя, номер телефона и username",
      ]],
      ["Зачем", [
        "Чтобы присылать расписание твоей группы, сообщать о заменах и показывать твое ДЗ",
        "Данные не продаются и не передаются для рекламы",
      ]],
      ["Кто видит", [
        "Твое ДЗ видишь только ты",
        "Автор бота видит служебные данные, когда разбирается со сбоем",
      ]],
      ["Где работает", [
        "Бот работает в Telegram и Cloudflare",
        "PDF колледжа разбирает GitHub Actions. В PDF нет данных учеников",
      ]],
      ["Сколько хранится", [
        "Выполненные ДЗ удаляются через 14 дней",
        "Остальное хранится, пока ты не попросишь его удалить",
        "Приложение запоминает последнее расписание и открытые фото на телефоне, чтобы открываться быстрее. Расписание хранится зашифрованным",
      ]],
      ["Как удалить", [
        "ДЗ можно удалить в «Учёба» или в «Мое ДЗ» в боте",
        "Чтобы удалить все свои данные, напиши @" + AUTHOR_CONTACT,
      ]],
    ],
  },
  terms: {
    title: "Условия использования",
    updated: "Редакция от 6 декабря 2026",
    sections: [
      [null, [
        "Бот и приложение бесплатные. Это независимый проект, официальное расписание публикует колледж",
      ]],
      ["Расписание", [
        "Расписание берется из PDF колледжа и недельного плана",
        "Бот проверяет PDF каждую минуту, но изменения могут появиться в PDF позже",
        "Если пару перенесли или отменили, уточни у куратора. Главный источник — колледж",
      ]],
      ["Домашние задания", [
        "Ты сам записываешь ДЗ и отвечаешь за то, что в нем написано",
        "Не загружай чужие личные данные и то, что нельзя публиковать",
      ]],
      ["Работа сервиса", [
        "Бот может временно не отвечать: сбой Telegram, Cloudflare или лимиты бесплатного тарифа",
        "Функции могут меняться. Об изменениях бот рассказывает в «Обновлениях»",
      ]],
      ["Связь", [
        "Вопросы, идеи и сообщения об ошибках — @" + AUTHOR_CONTACT,
      ]],
    ],
  },
};

const en = {
  privacy: {
    title: "Privacy policy",
    updated: "Version of 6 December 2026",
    sections: [
      [null, [
        "The bot and the app show the МГМК timetable and help you keep track of homework",
        "This page explains what they store and why",
      ]],
      ["What is stored", [
        "Your Telegram ID, group, language and settings: sound, changes, pin, pause",
        "Delivery marks: which timetable cards you received and which message is pinned",
        "Homework you add: subject, text, due date and done mark",
        "Links to homework photos and files. Telegram stores the files themselves",
        "Your rating of the bot, if you leave one",
      ]],
      ["What is not stored", [
        "Chat history, your name, phone number and username",
      ]],
      ["Why", [
        "To send your group’s timetable, tell you about changes and show your homework",
        "Data is never sold or shared for advertising",
      ]],
      ["Who can see it", [
        "Only you can see your homework",
        "The author sees service data when fixing a problem",
      ]],
      ["Where it runs", [
        "The bot runs on Telegram and Cloudflare",
        "GitHub Actions reads the college PDF. The PDF has no student data",
      ]],
      ["How long", [
        "Completed homework is deleted after 14 days",
        "Everything else is kept until you ask to delete it",
        "The app keeps the last timetable and opened photos on your phone so it opens faster. The timetable is stored encrypted",
      ]],
      ["Deleting data", [
        "Delete homework in Study or in My homework in the bot",
        "To delete all your data, message @" + AUTHOR_CONTACT,
      ]],
    ],
  },
  terms: {
    title: "Terms of use",
    updated: "Version of 6 December 2026",
    sections: [
      [null, [
        "The bot and the app are free. This is an independent project; the college publishes the official timetable",
      ]],
      ["Timetable", [
        "The timetable comes from the college PDF and the weekly plan",
        "The bot checks the PDF every minute, but changes may reach the PDF later",
        "If a class was moved or cancelled, check with your tutor. The college is the main source",
      ]],
      ["Homework", [
        "You add homework yourself and are responsible for its content",
        "Don’t upload other people’s personal data or anything that shouldn’t be shared",
      ]],
      ["Service", [
        "The bot may be unavailable for a while: Telegram or Cloudflare outages or free plan limits",
        "Features may change. The bot announces changes in What’s new",
      ]],
      ["Contact", [
        "Questions, ideas and bug reports — @" + AUTHOR_CONTACT,
      ]],
    ],
  },
};

export const legal = (lang, kind) => (lang === "en" ? en : ru)[kind];
