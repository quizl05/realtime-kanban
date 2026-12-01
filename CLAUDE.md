# Realtime Kanban (offline-first, collaborative)

Мини-аналог Linear/Trello: несколько пользователей одновременно двигают карточки и редактируют описания.
Приложение работает без интернета и синхронизирует изменения без потери данных.

## Стек

- Монорепозиторий: pnpm workspaces (`apps/web`, `apps/api`, `packages/shared`)
- Frontend (`apps/web`): React + TypeScript + Vite, TanStack Query, Zustand, dnd-kit, TipTap, Tailwind
- Backend (`apps/api`): Node.js + Fastify, WebSocket (Socket.io как плагин Fastify), Zod
- Данные: PostgreSQL + Prisma, Redis (pub/sub, кэш, rate limiting)
- Совместное редактирование: Yjs (CRDT) + Hocuspocus / y-indexeddb
- Фоновые задачи: BullMQ
- Инфраструктура: Docker Compose, GitHub Actions
- Тесты: Vitest (unit), Fastify app.inject() (интеграционные), Playwright (e2e)

## Общие правила

- Строгий TypeScript, без `any`
- Общие типы и Zod-схемы лежат в `packages/shared` и используются и фронтом, и бэком
- Каждая фича сопровождается тестами
- Перед завершением задачи запускать `pnpm lint`, `pnpm typecheck` и `pnpm test`
- Коммиты в формате Conventional Commits
- Работаем по этапам ниже, не забегаем вперёд

## Команды

- `pnpm docker:up`: поднять Postgres и Redis в Docker
- `pnpm db:migrate`: создать и применить миграцию Prisma
- `pnpm db:generate`: сгенерировать Prisma-клиент
- `pnpm dev:api`: запустить API в режиме разработки
- `pnpm dev:web`: запустить фронтенд в режиме разработки (http://localhost:5173)
- API это ESM, в относительных импортах пишем `.js`
- Интеграционные тесты требуют `pnpm docker:up`

## Фронтенд

- Стек `apps/web`: Vite, React 19, Tailwind 4, TanStack Query, React Router
- Цвета, шрифты и радиусы только из темы Tailwind (`@theme` в `apps/web/src/styles/index.css`), без захардкоженных значений
- Дизайн-референс лежит в `design/` (основной файл: `Kanban Sync Prototype v2.dc.html`). Папку не меняем
- Панель «Симуляция прототипа» из дизайна не часть продукта, её не переносим

## Этапы

### Этап 1. Основа

- Монорепозиторий, Docker Compose (Postgres, Redis), Prisma-схема: User, Board, Column, Card, BoardMember
- Авторизация: JWT access + refresh-токен в httpOnly cookie
- CRUD досок, колонок и карточек
- Drag-and-drop карточек (dnd-kit), порядок через fractional indexing
- Оптимистичные обновления в TanStack Query с откатом при ошибке

### Этап 2. Realtime

- Socket.io-комнаты на каждую доску
- Рассылка изменений всем участникам доски
- Индикатор присутствия (кто сейчас на доске)

### Этап 3. Совместное редактирование

- Описание карточки в TipTap поверх Yjs
- Курсоры и выделения других пользователей
- Сохранение Yjs-документов в Postgres

### Этап 4. Offline-first

- Хранение состояния в IndexedDB (y-indexeddb + очередь операций)
- Очередь синхронизации при восстановлении сети
- UI-индикатор статуса синхронизации

### Этап 5. Продакшен-фичи

- Роли owner / editor / viewer с проверкой на бэке через preHandler-хуки Fastify
- Audit log и undo/redo
- BullMQ: email-уведомления, дайджесты, экспорт доски
- Два инстанса API, синхронизированные через Redis: Socket.io Redis adapter и Redis-расширение Hocuspocus
- Sentry, метрики Prometheus, CI/CD в GitHub Actions
- e2e-тест с двумя браузерами, редактирующими одну доску

## Принятые решения

### Бэкенд на Fastify вместо NestJS

- Бэкенд на Fastify вместо NestJS: проще, ближе к чистому Node.js, меньше абстракций
- Socket.io подключаем как плагин Fastify
- Проверку ролей делаем preHandler-хуками, а не guards

### Yjs-сервер: Hocuspocus (Этап 3)

- Используем Hocuspocus, свой y-websocket-совместимый модуль не пишем
- Почему: готовое решение, хорошо интегрируется с TipTap, есть хуки для сохранения документов в Postgres. Свой модуль долго писать, и ценности для портфолио он не добавляет

### Синхронизация Yjs между инстансами API: Redis pub/sub (Этап 5)

- Используем готовое Redis-расширение Hocuspocus
- Почему: маршрутизация документа на один инстанс сложнее и хуже масштабируется

### Синхронизация после офлайна: дельта по версии доски (Этап 4)

- Клиент присылает последнюю известную версию доски, сервер отвечает пропущенными изменениями
- Запасной вариант: если разрыв слишком большой, доска перезагружается целиком

### Офлайн-операции без прав (Этапы 4–5)

- Если у пользователя отобрали права, пока он был офлайн, сервер отклоняет его операции с ответом 403
- Клиент откатывает локальные изменения и показывает уведомление вроде «У вас больше нет прав на редактирование, изменения не сохранены»

### Хранение audit log и истории Yjs (Этап 5)

- Audit log и история Yjs хранятся 90 дней, их чистит фоновая задача BullMQ
- Компактизация Yjs-документов (склейка накопленных обновлений в один снимок) тоже идёт фоновой задачей BullMQ
- До Этапа 5 не делаем

### Деплой (Этап 5)

- Фронт деплоим на Vercel, бэк вместе с Postgres и Redis — на Railway или Fly.io (выбрать при подготовке деплоя)
- Почему: для портфолио это самый простой вариант. VPS с Docker Compose даёт больше контроля, но требует больше возни

## Известный техдолг

- Zod-схемы лежат в `apps/api`, а не в `packages/shared`; фронт описывает типы ответов API вручную в `apps/web/src/api/types.ts`
- В старых компонентах остались `white/xx` вместо цветов темы (например, рамка шапки в `AppHeader`)
- Refresh-cookie с `SameSite=Lax` не будет работать, если фронт и API на разных доменах (Vercel и Railway/Fly.io): при деплое нужен общий домен
- Неиспользуемые `PresenceStack`, `SyncStatus` и `Avatar` ждут Этапов 2 и 4
