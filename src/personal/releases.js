import { themedButton } from "../chat-theme.js";
import { backToMenu, button, screenText, t } from "./view.js";

// Add new releases at the top. Keep the version IDs stable for old buttons.
export const releases = [
  {
    version: "V3.1", date: "15.12.2026", sections: ["added", "added", "added", "changed", "changed", "changed", "changed", "fixed", "fixed", "fixed"],
    ru: ["Поиск и профиль", [
      "В любом чате Telegram набери @MGMK_app и группу, например @MGMK_app 22МД завтра. Выбери расписание и отправь его в чат",
      "В настройках можно свернуть прошедшие пары и перемены, а также включить напоминания о ДЗ",
      "В профиле появились сова и история версий. В разделе идей можно предложить улучшение и проголосовать за чужое",
      "Преподаватель может подать заявку без выбора ученической группы. После одобрения бот пришлет расписание, когда оно доступно",
      "В разделе «Группы» преподаватель выбирает группу, предмет и дату, прикрепляет фото к заданию и при необходимости меняет его",
      "Куратор может указать свою группу в заявке. После подтверждения можно сообщить кабинет и подробности кураторского или информационного часа",
      "Настройки собраны по разделам. Снег стал легче для телефона, а выбранная тема включается раньше при запуске",
      "Главное меню открывается отдельно от карточки расписания. Исправлена смена закрепов при переходе на другой день",
      "Поиск преподавателей и кабинетов лучше справляется с нагрузкой. Исправлена загрузка фотографий в заданиях",
      "Бот лучше читает таблицы с подгруппами и смещенными столбцами. Если часть расписания не удалось разобрать, сверь ее с исходным PDF",
    ]],
    en: ["Search and profile", [
      "Type @MGMK_app and a group in any Telegram chat, then select a timetable to share",
      "Collapse past lessons and breaks or enable homework reminders in Settings",
      "Meet the profile owl, browse release notes, suggest improvements and vote on ideas",
      "Teachers can apply without a student group. After approval, the bot sends their timetable when available",
      "In Groups, teachers can choose a group, subject and date, attach photos and edit homework",
      "Class tutors can select their group when applying. Once approved, they can add a room and details for tutor and information hours",
      "Settings are grouped by topic. Snow uses fewer resources and the selected theme loads earlier",
      "The main menu opens separately from the timetable. Fixed pin changes between days",
      "Teacher and room search handles busy periods better. Fixed photo loading in homework",
      "The bot handles subgroups and shifted columns better. Check the original PDF if part of a timetable is unclear",
    ]],
  },
  {
    version: "V3.0", sections: ["added", "added", "added", "changed", "added"], date: "14.12.2026",
    ru: ["Зимнее обновление", [
      "Новое приложение: карточка «Сейчас» с кабинетом, преподавателем и временем до звонка, полоска недели",
      "Преподаватели выдают ДЗ группе в приложении. Бот сразу присылает уведомление, а после правки — «ДЗ изменено»",
      "Учеба: кнопка «Готово», свайп влево убирает задание, фото можно прикреплять альбомом",
      "Тема, порядок вкладок и легкий режим для слабых телефонов. Зима со снегом до 15 февраля",
      "Свой кабинет для преподавателей: пары, группы и неделя. Новая аватарка и адрес @MGMK_app",
    ]],
    en: ["Winter update", [
      "A new app: the Now card with the room, teacher and time to the bell, plus a week strip",
      "Teachers assign homework to a group in the app. The bot notifies you at once, and again when it is edited",
      "Study: a Done button, swipe left to remove a task, attach photos as an album",
      "Theme, tab order and a light mode for slower phones. Winter with snow until February 15",
      "A cabinet for teachers: lessons, groups and week. A new avatar and the @MGMK_app address",
    ]],
  },
  {
    version: "V2.1", sections: ["added", "added", "fixed", "fixed"], date: "10.12.2026",
    ru: ["Идеи для бота", [
      "В приложении открой Профиль → «Идеи для бота». Предлагай, что улучшить, и ставь сердечки идеям других",
      "Карточка «Сейчас» показывает, сколько осталось до конца перемены или обеда. Информационный час виден отдельно",
      "В «На неделю» вернулись кнопки дат. По кнопке открывается весь день",
      "Пометки ЛР и ЛП теперь видны и в приложении",
    ]],
    en: ["Bot ideas", [
      "Open Profile → Ideas for the bot in the app. Suggest improvements and vote for other ideas",
      "The Now card shows how much time is left in a break or lunch. Information periods appear separately",
      "The weekly timetable has date buttons again. Tap a date to open the full day",
      "Lab and practical lesson marks now appear in the app",
    ]],
  },
  {
    version: "V2.0", sections: ["added", "changed", "changed", "added"], date: "08.12.2026",
    ru: ["Запуск приложения", [
      "Приложение МГМК: расписание с карточкой «Сейчас», ДЗ с фото, поиск групп, преподавателей и кабинетов, избранное. Открыть — кнопка «Приложение» в меню или /app",
      "Кнопки стали спокойнее, «Приложение» стоит сверху",
      "Бот отвечает на нажатия быстрее",
      "Бот рассказывает, какие данные хранит и где. Удалить их можно командой /delete, бот напишет, когда закончит",
    ]],
    en: ["App launch", [
      "The МГМК app: timetable with the Now card, homework with photos, search for groups, teachers and rooms, favorites. Open it with the App button in the menu or /app",
      "Buttons are calmer, App is on top",
      "The bot answers taps faster",
      "The bot explains what data it keeps and where. Delete it any time with /delete, the bot tells you when it is done",
    ]],
  },
  {
    version: "V1.8", sections: ["changed", "added", "added", "changed"], date: "02.12.2026",
    ru: ["Вложения в ДЗ", [
      "В «Моем ДЗ» предметы без повторов, длинные названия стали короче, а для курсового проекта есть отдельная кнопка «(курсовой)»",
      "В «Настройках» выбери, что делать с ДЗ после урока: оставлять (зеленый), переносить в выполненные (синий) или удалять (красный)",
      "Выбери предмет и отправь до 15 фото и 5 файлов, с подписью или без нее. К готовому заданию добавь их через «Изменить», чтобы открыть — нажми «Показать вложения». Видео бот не принимает",
      "Выполненные задания удаляются через 14 дней",
    ]],
    en: ["Homework attachments", [
      "In My homework, subjects appear once, long names are shorter, and course projects have a separate button",
      "In Settings, choose what happens to homework after class: keep it (green), mark it done (blue), or delete it (red)",
      "Choose a subject and send up to 15 photos and 5 files, with or without a caption. Use Edit to add them to a saved assignment and Show attachments to open them. Videos are not supported",
      "Completed assignments are removed after 14 days",
    ]],
  },
  {
    version: "V1.7", sections: ["added", "changed", "fixed"], date: "29.11.2026",
    ru: ["Недельный план", [
      "В разделе «Мое ДЗ» нажми на предмет и дату, чтобы открыть текст задания",
      "С субботы после 16:30 по Минску кнопка «На неделю» открывает следующую учебную неделю",
      "Исправили пропажу фирменных эмодзи при обновлении закрепа",
    ]],
    en: ["Weekly plans", [
      "In My homework, tap a subject and date to open the assignment",
      "From Saturday at 16:30 Minsk time, the weekly view opens the next school week",
      "Fixed missing custom emoji when the pinned timetable refreshes",
    ]],
  },
  {
    version: "V1.6", sections: ["changed", "changed", "fixed"], date: "27.11.2026",
    ru: ["Быстрое меню", [
      "«Главное меню» открывается отдельно от фоновых обновлений расписания",
      "Расписание для группы и лички обновляется параллельно. Если колледж заменит PDF, бот продолжит отправку тем, кто еще ждет",
      "Поправили разбор PDF, где номер кабинета сливался с предметом или фамилией преподавателя",
    ]],
    en: ["Faster menu", [
      "The main menu opens independently of background timetable updates",
      "Group and personal timetables update in parallel. If the college replaces a PDF, delivery continues for people still waiting",
      "Fixed PDFs where a room number was merged with the subject or the teacher’s name",
    ]],
  },
  {
    version: "V1.5", sections: ["added", "added", "changed", "changed", "added"], date: "25.11.2026",
    ru: ["ДЗ в расписании", [
      "После выбора предмета можно написать ДЗ прямо в чат или ответить на подсказку",
      "Домашнее задание появляется в опубликованной карточке и сверяется с уроками из дневного PDF",
      "При открытии закреплённого дня бот обновляет старую карточку на месте",
      "В расписании на неделю все дни свёрнуты, воскресенье убрано",
      "У коротких перемен появился свой значок",
    ]],
    en: ["Homework cards", [
      "After choosing a subject, type in the chat or reply to the prompt",
      "Homework appears on the published card and follows the lessons in the daily PDF",
      "Opening the pinned day refreshes its existing card",
      "Weekdays and Saturday start collapsed, and Sunday is omitted",
      "Short breaks have their own icon",
    ]],
  },
  {
    version: "V1.4", sections: ["added", "added", "added", "added", "changed"], enSections: ["added", "added", "changed"], date: "23.11.2026",
    ru: ["Мое ДЗ", [
      "Открой «Мое ДЗ» в меню, выбери предмет и ответь боту текстом или ссылкой",
      "Нажми дату, чтобы сохранить ДЗ",
      "В расписании задания идут под парами, по порядку уроков",
      "Жми «ДЗ к этому дню», чтобы посмотреть все задания на день",
      "В кабинете преподавателя обновили расписание и закреп",
    ]],
    en: ["My homework", [
      "Open My homework in the main menu, choose a subject, reply with text or a link, and tap a date to save",
      "Assignments appear in lesson order. Tap Homework for this date to open a private summary for that day",
      "Updated the timetable card and pin in the teacher view",
    ]],
  },
  {
    version: "V1.3", sections: ["added", "changed"], date: "23.11.2026",
    ru: ["Вся неделя", [
      "В «На неделю» можно глянуть базовый план своей группы и свежие дневные PDF",
      "Расписание собрано в одном сообщении с пометкой, что пары могут поменяться",
    ]],
    en: ["Weekly timetable", [
      "This week combines your group’s weekly plan and the latest daily PDFs",
      "The whole plan opens in one message and is marked as tentative",
    ]],
  },
  {
    version: "V1.2", sections: ["changed", "changed", "added"], date: "23.11.2026",
    ru: ["Пары и перемены", [
      "Перемены и обед отделены от пар",
      "Прошедшие пары отмечены галочкой и собраны под своим заголовком",
      "Для 8-Сба в личке можно посмотреть, сколько осталось до конца текущей пары",
    ]],
    en: ["Lessons and breaks", [
      "Breaks and lunch stand out between classes",
      "Finished classes have a check mark and their own heading",
      "The 8-Сба personal timetable can show how long the current class has left",
    ]],
  },
  {
    version: "V1.1", sections: ["changed", "added", "changed", "changed"], date: "22.11.2026",
    ru: ["Простое меню", [
      "Все пары теперь в одном формате — время видно сразу",
      "Добавили фирменные эмодзи в сообщения и кнопки",
      "В настройках зеленое значит «включено», красное — «выключено»",
      "Обновили личку и кабинет преподавателя",
    ]],
    en: ["Simpler menus", [
      "Every class uses the same layout with the time up front",
      "Custom emoji now appear in messages and buttons",
      "In Settings, green means on and red means off",
      "Updated the personal chat and teacher view",
    ]],
  },
  {
    version: "V1.0", sections: ["changed", "added", "added"], date: "22.11.2026",
    ru: ["Единый стиль МГМК", [
      "Расписание, настройки и справка оформлены в одном стиле МГМК",
      "В таблице можно листать опубликованные дни. Прошедшие уроки раскрываются отдельно",
      "В меню появились цветные кнопки, фирменные иконки и история версий",
    ]],
    en: ["МГМК redesign", [
      "The timetable, settings and help share a single МГМК style",
      "Browse published days in the table and expand completed lessons when needed",
      "The menu has colored buttons, animated icons and a release history",
    ]],
  },
  {
    version: "V0.8", sections: ["added", "added"], enSections: ["added"], date: "21.11.2026",
    ru: ["Сейчас и дальше", ["Для 8-Сба карточка показывает текущую и следующую пару", "Если поменяется время или кабинет, это будет видно в той же карточке"]],
    en: ["Now and next", ["The 8-Сба pilot adds the current and next lesson to the card. Time and room changes appear there too"]],
  },
  {
    version: "V0.7", sections: ["added", "changed", "changed"], enSections: ["added", "changed"], date: "20.11.2026",
    ru: ["Оценка бота", ["Добавили оценку бота", "На 8-Сба попробовали виджет, потом убрали его из-за ограничения Telegram", "Расписание осталось в чате"]],
    en: ["Bot ratings", ["Users could now rate the bot", "The 8-Сба HTML widget pilot was paused after a Telegram restriction. Timetables stayed available in chat"]],
  },
  {
    version: "V0.6", sections: ["changed", "changed"], date: "19.11.2026",
    ru: ["Тихие часы", ["С 20:00 до 06:30 по Минску бот проверяет расписание раз в 15 минут", "Кнопки работают сразу, а главное меню открывается отдельно от закрепа"]],
    en: ["Quiet hours", ["Background checks switched to a 15-minute interval from 20:00 to 06:30 Minsk time. Buttons still respond immediately", "The main menu opens separately from the pinned timetable"]],
  },
  {
    version: "V0.5", sections: ["changed", "added", "changed"], date: "16–18.11.2026",
    ru: ["Доставка расписания", ["16.11 · Личные карточки стали быстрее приходить после нового PDF", "17.11 · Добавили кнопку поддержки автора", "18.11 · Карточки в личку приходят параллельно"]],
    en: ["Faster delivery", ["16 November · Personal cards were queued faster after a new PDF arrived", "17 November · Added voluntary support for the author", "18 November · Personal deliveries began running concurrently so one slow request would not hold up others"]],
  },
  {
    version: "V0.4", sections: ["added", "fixed"], enSections: ["added"], date: "15.11.2026",
    ru: ["Возврат закрепа", ["Длинное расписание можно листать в одном сообщении", "Исправили включение автообновлений и возврат удаленного закрепа"]],
    en: ["Pin recovery", ["Long timetables gained paging in one message. Resuming updates and recovering a deleted pin were fixed"]],
  },
  {
    version: "V0.3", sections: ["changed"], date: "13.11.2026",
    ru: ["Быстрые кнопки", ["Кнопки в личке работают сразу, даже когда бот обновляет много карточек"]],
    en: ["Faster buttons", ["Personal button taps began running immediately. Manual requests received reserved capacity when background load was high"]],
  },
  {
    version: "V0.2", sections: ["added", "added"], enSections: ["added"], date: "12.11.2026",
    ru: ["Обратная связь", ["В «Обратной связи» можно написать автору", "В «О боте и данных» рассказали, откуда берется расписание"]],
    en: ["User feedback", ["Added Feedback and About and privacy screens with the author’s contact and an explanation of the timetable source"]],
  },
  {
    version: "V0.1", sections: ["added", "added"], enSections: ["added"], date: "11.11.2026",
    ru: ["Первый открытый выпуск", ["Выложили код бота на GitHub под лицензией MIT", "Там же лежат инструкция и примеры настроек"]],
    en: ["Open source", ["The bot source was published under the MIT license with instructions and example configuration"]],
  },
];

const actionFor = release => `updates:${release.version.toLowerCase()}`;
const repository = "https://github.com/Tylerye/mgmk-schedule-bot-open-source";

export function releasePage(user, target, branded) {
  const language = user.language === "en" ? "en" : "ru";
  const en = language === "en";
  const w = t(user);
  const main = backToMenu(user, branded).inline_keyboard;
  const archiveLabel = en ? "Release timeline" : "Хронология";
  const archiveExplanation = en ? "We numbered the early milestones when we made this archive"
    : "V0.x — номера, которые мы добавили для архива";

  if (target === "history") {
    const chronological = releases.toReversed();
    const timeline = chronological.map((release, index) => {
      const end = index === chronological.length - 1;
      return `${end ? "◆" : "│"} <b>${release.version}</b> · <i>${release.date}</i>\n${end ? " " : "│"}  ${release[language][0]}`;
    }).join("\n");
    const buttons = chronological.map(release => button(release.version, actionFor(release), { branded,
    }));
    const rows = [];
    for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
    return {
      text: screenText("updates", `<b>${archiveLabel} · МГМК</b>\n<i>${en ? "From the first open-source release" : "С первого открытого выпуска"}</i>\n\n${timeline}\n\n<i>${archiveExplanation}</i>`, branded),
      keyboard: { inline_keyboard: [...rows, [themedButton("GitHub", { url: repository }, "github", { branded })], ...main] },
    };
  }

  const page = Math.max(0, releases.findIndex(release => release.version.toLowerCase() === target));
  const release = releases[page];
  const [title, notes] = release[language];
  const status = page === 0 ? (en ? "Stable release" : "Свежая версия") : (en ? "Archive milestone" : "Из архива");
  const navigation = [];
  if (page > 0) navigation.push(button("← " + releases[page - 1].version, actionFor(releases[page - 1]), { branded }));
  if (page + 1 < releases.length) navigation.push(button(releases[page + 1].version + " →", actionFor(releases[page + 1]), { branded }));
  return {
    text: screenText("updates", `<b>${w.updates} · ${release.version}</b>\n<i>${status} · ${release.date}</i>\n\n<b>${title}</b>\n\n${notes.map(note => "• " + note).join("\n\n")}`, branded),
    keyboard: { inline_keyboard: [
      ...(navigation.length ? [navigation] : []),
      [button(archiveLabel, "updates:history", { branded })],
      ...main,
    ] },
  };
}
