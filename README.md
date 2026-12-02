![Nova RP Launcher](.github/cover.png)

# Nova RP Launcher

Лаунчер для проекта NOVA RP. Показывает новости и онлайн серверов, работает с RAGE Multiplayer и запускает клиент с выбранным сервером.

Интерфейс написан на Preact и TypeScript. Запросы к API, работа с реестром, загрузка установщика и запуск клиента выполняются в Rust через Tauri 2.

Для игры через него, достаточно скачать [последнюю версию из релиза](https://github.com/whxtelxs/Nova-RP-Launcher/releases/latest).

## Разработка

Нужны Node.js 22.12 или новее, Rust с тулчейном MSVC, Microsoft C++ Build Tools и WebView2. [Требования Tauri для Windows](https://v2.tauri.app/start/prerequisites/#windows)

```powershell
npm ci
npm run tauri dev
```

## Сборка

```powershell
npm run tauri build
```

Папка `src-tauri/resources/cef-connect/` включается в сборку целиком, берётся из оригинального лаунчера. Для подключения в один клик в ней должны быть `NovaConnect.exe` и полный каталог `_internal/`. Если помощник недоступен, лаунчер открывает RAGE MP и показывает адрес сервера для Direct Connect.

## Лицензия

Исходный код лаунчера распространяется по лицензии [MIT](LICENSE).
На NovaConnect, сторонние библиотеки, логотипы и материалы NOVA RP распространяются условия их правообладателей.
