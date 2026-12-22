# MiNT RAGE MP Bridge

Бридж помогает перенести игровой режим с RAGE MP на **MiNT Multiplayer**. Клиентские и серверные скрипты на JavaScript работают через знакомый объект `mp`. Для серверных проектов на C# есть адаптер `Mint.RageCompat` с типами `GTANetworkAPI`.

[**Скачать готовый ZIP**](https://github.com/DaVillka/mint-ragemp-bridge/releases/latest/download/MiNT-RAGE-Bridge.zip) · [Релизы](https://github.com/DaVillka/mint-ragemp-bridge/releases) · [API JavaScript](ragemp-bridge/README.md) · [Руководство по C#](dotnet/README.md)

В ZIP уже подготовлены клиентские файлы и собран серверный пример C#. Для установки выбирайте `MiNT-RAGE-Bridge.zip` в разделе **Assets**. Архивы **Source code** пригодятся для разработки.

## Что потребуется

- Сервер и клиент MiNT Multiplayer с поддержкой API этой сборки. Проверено на MiNT 1.2.0 с протоколом 165, ABI модулей 27 и C ABI для .NET 32.
- Node.js для подготовки ресурсов. Проверено на Node.js 24. Парсер Acorn включён в поставку.
- Для варианта на C# понадобится .NET 10. Для сборки из исходников установите .NET SDK 10.

Сервер MiNT, лаунчер, GTA V, игровые моды, базы данных и DLC устанавливаются отдельно.

## Первый запуск на JavaScript

1. Распакуйте ZIP и скопируйте папку `ragemp-bridge` в `resources` сервера. Проверьте, что файл доступен по пути `resources/ragemp-bridge/resource.toml`.
2. В папке `resources/ragemp-bridge` выполните `node prepare.mjs --check`.
3. В основной секции `server.toml` добавьте модуль `js` и ресурс `ragemp-bridge` к существующим спискам. На отдельном тестовом сервере достаточно этих двух строк.

```toml
modules = ["js"]
resources = ["ragemp-bridge"]
```

4. Запустите сервер и подключитесь через MiNT. В консоли клиента появятся `pong` и `RPC sum: 5`. Нажмите **F7**, чтобы открыть или закрыть тестовую страницу CEF.

Пример показывает полный путь события от клиента до сервера и обратно. Клиент отправляет сообщение, сервер возвращает его тому же игроку.

**[Сервер](ragemp-bridge/gamemode/packages/example/index.js)**

```js
mp.events.add('bridge:ping', (player, message) => {
    player.call('bridge:pong', [message]);
});
```

**[Клиент](ragemp-bridge/gamemode/client_packages/index.js)**

```js
mp.events.add('bridge:pong', message => mp.console.logInfo('pong:', message));
mp.events.add('playerReady', () => mp.events.callRemote('bridge:ping', 'hello'));
```

## Как подключить свой мод

Сохраните исходный мод отдельно. В рабочей копии ресурса замените демонстрационные файлы своими. Удалите `gamemode/packages/example` и тестовую страницу `gamemode/client_packages/ui`, если они больше не нужны.

| Папка в `ragemp-bridge` | Содержимое |
| --- | --- |
| `gamemode/packages` | Серверный JavaScript с `index.js`, точкой входа `package.json.main` или каталогами пакетов. Установите здесь серверные зависимости мода. |
| `gamemode/client_packages` | Клиентский CommonJS, страницы CEF и их ресурсы. Точка входа — `index.js` или `package.json.main`. TypeScript и ESM заранее соберите в CommonJS. |

Выполните команды из папки ресурса. Первые две выводят отчёты о вызовах API без запуска мода. Последние две подготавливают и проверяют клиентские файлы.

```sh
node inspect-project.mjs gamemode/packages --side server
node inspect-project.mjs gamemode/client_packages --side client
node prepare.mjs
node prepare.mjs --check
```

Правьте исходники в `gamemode`. Повторяйте подготовку после изменения клиентских файлов или `bridge.config.json`. Папка `prepared` создаётся заново. Всё, что попадает в клиентские файлы, доступно игрокам. Храните пароли и ключи на сервере.

## Сервер на C#

Для готового примера скопируйте `rage-example` из релиза в `resources`. Рядом создайте копию `ragemp-bridge` под именем `rage-client`. Скопируйте в неё содержимое `dotnet/client` с заменой файлов. В папке `rage-client` выполните `node prepare.mjs` и `node prepare.mjs --check`.

```toml
modules = ["csharp", "js"]
resources = ["rage-example", "rage-client"]
```

После подключения проверьте ответ `Pong 1` и команду `/ping`. Для переноса своего проекта нужны исходники C# и пересборка с `Mint.RageCompat`. См. [пример ресурса](dotnet/example/ExampleResource.cs) и [пошаговую инструкцию](dotnet/README.md).

## Ограничения

- Совместимость с RAGE MP частичная. Неподдерживаемые вызовы могут выдавать предупреждение или ошибку. Отчёт `inspect-project.mjs` не проверяет игровое поведение.
- Событие `incomingDamage` на клиенте сообщает об уроне. Отмену обрабатывает сервер через `weaponDamage`. Сценарные взрывы транспорта вызывайте на сервере.
- Доступны natives из каталога MiNT. Блокирующий `mp.game.wait` требует перехода на асинхронное ожидание. Для отдельных модулей есть параметр `migrateWait`.
- Пути `package://` относятся к клиентскому ресурсу. Страницы со своей политикой CSP могут потребовать ручной интеграции CEF. Проверьте загрузку изображений, шрифтов и звуков.
- Базы данных, авторизацию и внешние сервисы подключает разработчик мода. DLC загружаются как ресурсы MiNT. Для отдельной публикации `game_resources` задайте `"separateGameResources": true` в `bridge.config.json` рядом с `resource.toml`.

## Разработка

После клонирования выполните команды из корня репозитория. Подготовка создаст файлы демонстрационного ресурса. Библиотеки для сборки C# находятся в `dotnet/lib`.

```sh
node ragemp-bridge/prepare.mjs
node ragemp-bridge/prepare.mjs --check
node ragemp-bridge/test.mjs
dotnet build dotnet/example/RageExample.csproj -c Release
dotnet run --project dotnet/Mint.RageCompat.Tests/Mint.RageCompat.Tests.csproj -c Release
```

Три дополнительные проверки сверяют natives с каталогом и SDK MiNT. Они выполняются, если переменная окружения `MINT_SOURCE_ROOT` указывает на корень исходников MiNT. Остальные тесты работают автономно.

[Сторонние компоненты и лицензии](THIRD-PARTY.md)
