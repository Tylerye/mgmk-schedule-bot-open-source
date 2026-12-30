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
  remove: "Удалить мои данные",
  confirm: "Удалить профиль, настройки и ДЗ? Бот перестанет присылать сообщения",
  deleting: "Удаляем данные. Если это займет больше минуты, попробуй снова чуть позже",
  deleted: "Твои данные удалены. Сообщения и файлы в чате можно удалить в Telegram",
  privacy: { title: "Политика", updated: "Редакция от 15 декабря 2026", sections: [
    ["Что хранится", [
      "Telegram ID, группа, язык и настройки — для расписания и уведомлений",
      "Текст ДЗ и ссылки на вложения — файлы хранит Telegram",
      "Твоя оценка, если ты ее поставишь",
      "Отметки об отправке — чтобы бот не присылал одно и то же дважды",
      "Дата последнего входа в приложение — для общего счетчика, сколько человек открывало его за день",
      "Идеи, отзывы, фото в отзывах и голоса — в приложении видны текст, фото, число голосов и ответ разработчика. Имя автора не показывается",
      "Telegram ID автора и голосующих — для ограничения публикаций, учета голосов, уведомлений об ответах и смене статуса, удаления идей, отзывов и голосов вместе с профилем",
      "Заявка преподавателя — имя и ник в Telegram, выбранная фамилия в расписании, кураторская группа и решение по заявке. Владелец проверяет заявку, бот сообщает о решении в Telegram",
      "Кабинет преподавателя — привязка расписания к Telegram ID. В общих списках видны имена участников",
    ]],
    ["Где и сколько", [
      "Telegram, Cloudflare и GitHub работают за пределами Беларуси",
      "GitHub разбирает PDF с расписанием",
      "Через 14 дней после выполнения ДЗ исчезает из списка. Бот удаляет запись и ссылки на файлы при сохранении или фоновой очистке небольшими порциями",
      "Часть служебных записей чистится через 7–30 дней",
      "Профиль хранится, пока ты пользуешься ботом",
      "Если автообновления на паузе, профиль может удалиться не раньше чем через 180 дней без входа. Профили с заявкой преподавателя, групповыми связями или закрепом сохраняются",
      "На устройстве — последнее расписание, ДЗ, открытые фото, оформление, порядок вкладок и настройка скрытия прошедших пар. После /delete открой приложение на каждом устройстве для очистки кеша",
    ]],
    ["Удаление и связь", [
      "Открой настройки в профиле и нажми «Удалить мои данные» или отправь боту /delete",
      "Сообщения и файлы в чате можно удалить отдельно в Telegram",
      "Если ты преподаватель, можешь попросить скрыть свое имя",
      "Напиши мне в Telegram — @" + AUTHOR_CONTACT,
    ]],
  ] },
  guide: { title: "Как пользоваться", updated: "Коротко о главном", sections: [
    ["Расписание", [
      "Листай дни — проведи пальцем по расписанию влево или вправо",
      "Неделя — проведи по полоске дней, чтобы сменить неделю",
      "Сейчас — карточка сверху показывает, сколько осталось до конца пары или до начала",
      "Домашка — открой задание под парой или добавь его во вкладке «Учеба»",
      "В любом чате — напиши @MGMK_app и группу, например @MGMK_app 22МД завтра",
    ]],
    ["Учеба", [
      "Выполнено — нажми на кружок у задания",
      "Вернуть — открой «Выполнено» и нажми на кружок еще раз",
      "Отменить — внизу появится уведомление с кнопкой отмены",
      "Фото и файлы — прикрепляй к заданию, они открываются прямо в приложении",
    ]],
    ["Поиск", [
      "Группы, преподаватели, кабинеты — переключай сверху и ищи по названию или фамилии",
      "Свободные кабинеты — во вкладке кабинетов видно, какие свободны сейчас",
      "Избранное — нажми звезду в углу, и группа или преподаватель будут первыми",
    ]],
    ["Профиль", [
      "Настройки — выбери уведомления, закреп, оформление и вкладки",
      "Прошедшие пары — включи скрытие в настройках. Нажми на строку над парами, чтобы снова увидеть их и открыть ДЗ",
      "Идеи для бота — предложи свою или нажми на сердце. Через меню с тремя точками можно удалить свою идею",
      "Кабинет преподавателя — выбери себя в расписании и отправь заявку. Решение придет в Telegram",
      "Удалить данные — в настройках или командой /delete в чате",
    ]],
  ] },
  terms: { title: "Условия использования", updated: "Редакция от 15 декабря 2026", sections: [
    ["Расписание и ДЗ", [
      "Бот и приложение бесплатны",
      "Поддержать автора можно по желанию",
      "Если пару перенесли или отменили, уточни у куратора",
      "Если в ДЗ что-то не то — напиши мне, уберу",
    ]],
    ["Идеи и кабинет преподавателя", [
      "Идеи и отзывы (текст и прикрепленные фото) видны другим пользователям без имени. Отзыв можно удалить, владелец может его скрыть. Срок хранения отзывов — 90 дней с последующей очисткой. Не публикуй личные данные",
      "Свою идею можно удалить. Разработчик может ответить, изменить статус, скрыть или удалить идею",
      "Заявка в кабинет преподавателя — выбирай только свое имя в расписании",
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
  remove: "Delete my data",
  confirm: "Delete your profile, settings and homework? Messages from the bot will stop",
  deleting: "We’re deleting your data. If it takes more than a minute, try again shortly",
  deleted: "Your data was deleted. You can delete messages and files from the chat in Telegram",
  privacy: { title: "Privacy policy", updated: "Version of 15 December 2026", sections: [
    ["What’s stored", [
      "Telegram ID, group, language and settings for your timetable and alerts",
      "Homework text and attachment links — Telegram keeps the files",
      "Your rating if you leave one",
      "Delivery records so the bot doesn’t send the same message twice",
      "The date you last opened the app — for a total count of how many people opened it that day",
      "Ideas, reviews, review photos and votes — the app shows the text, photo, vote count and developer reply without the author’s name",
      "Telegram IDs of authors and voters — to limit posts, count votes, notify authors of replies and status changes, and delete ideas, reviews and votes with the profile",
      "Teacher requests — Telegram name and username, selected timetable name, tutor group and decision. The owner reviews the request and the bot sends the decision in Telegram",
      "Teacher account — a timetable linked to a Telegram ID. Shared lists show participant names",
    ]],
    ["Where and for how long", [
      "Telegram, Cloudflare and GitHub operate outside Belarus",
      "GitHub processes the timetable PDFs",
      "Completed homework leaves the list after 14 days. The bot removes the record and file links on save or in small background batches",
      "Some service records are cleared after 7–30 days",
      "Your profile stays saved while you use the bot",
      "If updates are paused, your profile may be deleted after at least 180 days without use. Profiles with teacher applications, shared group records or pinned cards are kept",
      "On this device — the last timetable, homework, opened photos, appearance, tab order and the option to hide past classes. After /delete open the app on each device to clear its cache",
    ]],
    ["Deletion and contact", [
      "Open settings in your profile and tap Delete my data, or send /delete to the bot",
      "You can delete chat messages and files separately in Telegram",
      "If you teach at the college, you can ask me to hide your name",
      "Message me on Telegram — @" + AUTHOR_CONTACT,
    ]],
  ] },
  guide: { title: "How to use", updated: "The essentials", sections: [
    ["Timetable", [
      "Change the day — swipe the timetable left or right",
      "Change the week — swipe the strip of days",
      "Now — the top card shows how long until the class ends or starts",
      "Homework — open a task under a class or add one in Study",
      "Any chat — type @MGMK_app and a group, for example @MGMK_app 22МД tomorrow",
    ]],
    ["Study", [
      "Done — tap the circle next to a task",
      "Reopen — open Done and tap the circle again",
      "Undo — a notice with an undo button appears at the bottom",
      "Photos and files — attach them to a task, they open right in the app",
    ]],
    ["Search", [
      "Groups, teachers, rooms — switch at the top and search by name",
      "Free rooms — the rooms tab shows which are free now",
      "Favorites — tap the star in the corner to keep a group or teacher on top",
    ]],
    ["Profile", [
      "Settings — choose alerts, pinning, appearance and tabs",
      "Past classes — hide them in Settings. Tap the row above your classes to see them and open homework again",
      "Ideas — post a suggestion or tap the heart. Use the three dots to delete your idea",
      "Teacher account — select your name on the timetable and apply. The decision arrives in Telegram",
      "Delete your data — in Settings or with /delete in the chat",
    ]],
  ] },
  terms: { title: "Terms of use", updated: "Version of 15 December 2026", sections: [
    ["Timetable and homework", [
      "The bot and app are free",
      "You can support the author if you want to",
      "If a class moves or is cancelled, check with your tutor",
      "If something's wrong with a homework item, message me and I'll remove it",
    ]],
    ["Ideas and teacher accounts", [
      "Other users can read ideas and reviews (text and attached photos) without names. You can delete your review and the owner can hide it. Reviews are scheduled for deletion after 90 days. Keep personal information out of posts",
      "You can delete your idea. The developer can reply, change its status, hide or delete it",
      "Teacher requests — select only your own name on the timetable",
    ]],
  ] },
};

export const legalWords = lang => lang === "en" ? en : ru;
export const legal = (lang, kind) => legalWords(lang)[kind];
