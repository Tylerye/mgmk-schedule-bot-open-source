# Бот расписания МГМК

Неофициальный Telegram-бот с расписанием и домашними заданиями для студентов и преподавателей МГМК.

[Открыть бота в Telegram](https://t.me/mgmk_8cba_schedule_bot)

[![CI](https://github.com/Tylerye/mgmk-schedule-bot-open-source/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Tylerye/mgmk-schedule-bot-open-source/actions/workflows/verify.yml)

## Возможности

- Расписание группы на день и неделю в чате и Telegram Mini App.
- Автоматический разбор PDF колледжа, обновление карточек и уведомления об изменениях.
- Закреп расписания в личных сообщениях и подключенной Telegram-группе.
- Личные домашние задания и задания от преподавателей.
- Кабинет преподавателя с расписанием, автокарточками и заданиями для групп.

## Скриншоты

<p align="center">
  <img src="docs/media/01-winter-demo.gif" width="360" alt="Зимняя демонстрация бота МГМК">
</p>

<p align="center">
  <img src="docs/media/02-schedule.webp" width="18%" alt="Расписание и текущий урок">
  <img src="docs/media/03-homework.webp" width="18%" alt="Домашние задания рядом с уроками">
  <img src="docs/media/04-homework-photos.webp" width="18%" alt="Фотографии к заданию">
  <img src="docs/media/05-search.webp" width="18%" alt="Поиск группы и кабинета">
  <img src="docs/media/06-profile.webp" width="18%" alt="Профиль и настройки">
</p>

## Стек

JavaScript, Telegram Bot API и Mini App, Cloudflare Workers и D1, GitHub Actions для обработки PDF и CI.

## Развертывание

Инструкция по настройке своего экземпляра находится в [DEPLOYMENT.md](DEPLOYMENT.md). Для локальной проверки используются `npm ci`, `npm test` и `npm run check:privacy`.

Код под лицензией [MIT](LICENSE). Условия для сторонних компонентов описаны в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
