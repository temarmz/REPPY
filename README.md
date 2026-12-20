# REPPY — Prototype V0

Интерактивный mobile-first прототип сервиса для персонального тренера и его учеников.

В этой версии тренер и ученик входят по коду из письма. Перед выпуском требуется [настройка отправки писем](docs/email-auth.md). Расписание, тренировки, результаты, абонементы и уведомления синхронизируются через Supabase; локальный режим остаётся для изолированных демо- и E2E-проверок.

## Запуск

```bash
npm install
npm run dev
```

Production-сборка для проверки и публикации на Timeweb:

```bash
npm run build:pages
```

Полный набор проверок перед публикацией:

```bash
npm test
npm run lint
npm run typecheck
npm run test:e2e
```

Read-only проверка hosted backend и очереди Telegram запускается отдельно с локальным `.env.admin.local`:

```bash
npm run backend:health
```

Ручной backup бесплатного hosted Supabase и проверка его контрольных сумм:

```bash
npm run backup:create
npm run backup:verify
```

Архивы сохраняются в исключённой из Git папке `.backups`; рабочую копию нужно перенести в зашифрованное хранилище вне компьютера.

Для первого локального запуска E2E-тестов установи браузеры командой `npx playwright install chromium webkit`. Команда `npm run test:e2e` сама собирает production-версию, запускает локальный preview и проверяет полный набор сценариев в мобильном Chromium. Критический quality gate дополнительно запускается в WebKit с профилем iPhone, на ширине 360 px, в светлой теме и на десктопе. После завершённого прогона CI сохраняет HTML-отчёт и диагностику неуспешных попыток, включая первый trace, видео и скриншоты, даже если retry затем прошёл.

Статическая сборка создаётся в `pages-dist`. [REPPY](https://reppyapp.ru/) публикуется через [.github/workflows/release.yml](.github/workflows/release.yml). Каждый push в `main` запускает Web CI и REPPY iOS для одного коммита, включая изменения только веба. После успеха обоих наборов GitHub собирает сайт с публичными переменными `VITE_SUPABASE_URL` и `VITE_SUPABASE_PUBLISHABLE_KEY` и проверяет, что коммит ещё последний. Только затем обновляет ветку `timeweb-production` и сверяет опубликованный `release.json` и привязку Apple.

В Timeweb выберите `timeweb-production`, автосборку по последнему коммиту, команду `npm run build:pages` и каталог `pages-dist`. В этой ветке лежит готовая статика и скрипт копирования. Не вносите правки напрямую и не задавайте SHA вручную. Для повтора запустите REPPY release на `main`. Отдельные запуски Web CI, REPPY iOS и проверки PR не публикуют сайт.

Графические исходники хранятся только в `public`. Папка `pages-dist` — временный, исключённый из Git результат сборки: Vite пересоздаёт её командой `npm run build:pages`, копируя туда только материалы, необходимые опубликованному сайту. После локальной проверки папку можно удалить — на публикацию это не влияет.

## Данные и авторизация

При настроенных `VITE_SUPABASE_URL` и `VITE_SUPABASE_PUBLISHABLE_KEY` приложение использует Supabase и вход по почте. Для входа через Telegram выберите «Telegram и другие способы». Можно также настроить [вход по SMS](docs/sms-auth.md). Тренер создаёт кабинет, ученик принимает одноразовое приглашение тренера. Пользователи Telegram и SMS привязывают почту в профиле действующего кабинета.

Без Supabase-переменных включается изолированный демо-адаптер на `localStorage`; видео в нём хранятся в IndexedDB. Этот режим используется для разработки и E2E и не смешивается с рабочими аккаунтами.

Рабочее название всех экранов прототипа — **REPPY**.

## Нативный iPhone-клиент

Swift/SwiftUI-проект для iPhone с iOS 18+ находится в [`ios/REPPY.xcodeproj`](ios/REPPY.xcodeproj). Он использует тот же Supabase и способы входа. [Локальный запуск и архитектура](ios/README.md), [матрица проверки паритета](docs/ios-parity.md). Для сборки нужен Xcode 16 или новее; наличие исходников не заменяет проверку на iOS 18.

## Документация

- [Библиотека компонентов и правила изменения дизайна](docs/component-library.md)
- [Постоянные принципы дизайна: поверхности, цвета и размеры](docs/design-principles.md)

- [ТЗ: прогрессия ученика по упражнениям](docs/student-exercise-progress.md)
- [ТЗ: абонементы учеников](docs/subscriptions.md)
- [ТЗ: асинхронные онлайн-тренировки](docs/online-workouts.md)
- [Личные заметки тренера в веб-версии](docs/trainer-notes.md)
- [Актуальный backlog](docs/backlog.md)
- [Backend: стек, схема и локальный запуск](docs/backend.md)
- [Архив завершённого ТЗ по модели тренировок](docs/archive/training-assignment-model.md)
- [Архитектура данных и путь к backend](docs/data-architecture.md)

Разбор сбоев перед массовым тестом: [логи, восстановление, откат и стоп-условия](docs/test-operations.md). Локальные репетиции: `npm run ops:restore-drill`, `npm run ops:rollback-drill`; проверки WebKit: `npm run test:ops:web`.
