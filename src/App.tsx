import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import "@fontsource-variable/inter";
import "./App.css";
import forum from "./assets/forum.svg";
import home from "./assets/home.svg";
import logo from "./assets/nova-logo.png";
import online from "./assets/online.svg";
import settings from "./assets/settings.svg";
import store from "./assets/store.svg";
import support from "./assets/support.svg";
import { NewsArticle, NewsGallery, useNews } from "./News";
import { SettingsDialog } from "./SettingsDialog";
import { Skeleton } from "./Skeleton";
import { GameLaunch } from "./GameLaunch";
import { ServerPicker, playerCount, useServers } from "./ServerPicker";
import { readPreference, savePreference } from "./preferences";

const serverPreference = "nova-rp.server-id";

const navigation = [
  { id: "home", label: "Главная", icon: home },
  { id: "store", label: "Магазин", icon: store, url: "https://novarp.ru/donate" },
  { id: "forum", label: "Форум", icon: forum, url: "https://forum.nova-rp.com/" },
  { id: "support", label: "Поддержка", icon: support, url: "https://discord.com/invite/qJjZ9k2XfJ" },
  { id: "settings", label: "Настройки", icon: settings },
];

function openInBrowser(event: MouseEvent) {
  if (!isTauri() || !(event.currentTarget instanceof HTMLAnchorElement)) return;
  const url = event.currentTarget.href;
  event.preventDefault();
  void openUrl(url).catch((error: unknown) => console.error("Не удалось открыть ссылку", url, error));
}

export default function App() {
  const articleRef = useRef<HTMLDivElement>(null);
  const previewButtonRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLDialogElement>(null);
  const servers = useServers();
  const [serverId, setServerId] = useState(() => {
    const saved = Number(readPreference(serverPreference));
    return Number.isInteger(saved) && saved > 0 && saved <= 0xffff_ffff ? saved : undefined;
  });
  const selectedServer = servers?.find(({ id }) => id === serverId)
    ?? servers?.find(({ isOnline }) => isOnline)
    ?? servers?.[0];
  const { items: news, bodies } = useNews();
  const [selectedNewsId, setSelectedNewsId] = useState<number>();
  const focusAfterNavigation = useRef(false);
  const latestNews = news?.[0];
  const selectedNews = news?.find(({ id }) => id === selectedNewsId);

  useLayoutEffect(() => {
    if (!focusAfterNavigation.current) return;
    focusAfterNavigation.current = false;
    const target = selectedNews ? articleRef.current : previewButtonRef.current;
    target?.focus({ preventScroll: true });
  }, [selectedNews?.id]);
  const totalPlayers = servers?.reduce((total, server) => total + (server.isOnline ? server.players : 0), 0);

  function openNews(id: number) {
    focusAfterNavigation.current = true;
    setSelectedNewsId(id);
  }

  function closeNews(event: MouseEvent) {
    if (selectedNewsId === undefined) return;
    focusAfterNavigation.current = event.detail === 0;
    setSelectedNewsId(undefined);
  }

  return (
    <div class="launcher">
      <aside class="sidebar">
        <img class="sidebar__logo" src={logo} alt="NOVA" width="105" height="27" />
        <nav class="navigation" aria-label="Разделы лаунчера">
          {navigation.map(({ id, label, icon, url }) => {
            const content = <><img src={icon} width="16" height="16" alt="" />{label}</>;
            return url ? (
              <a class="navigation__item" key={id} href={url} target="_blank" rel="noopener noreferrer"
                onClick={openInBrowser}>{content}</a>
            ) : (
              <button
                type="button"
                class="navigation__item"
                key={id}
                aria-current={id === "home" ? "page" : undefined}
                aria-haspopup={id === "settings" ? "dialog" : undefined}
                onClick={id === "settings" ? () => settingsRef.current?.showModal() : closeNews}
              >
                {content}
              </button>
            );
          })}
        </nav>
        <div class="online" aria-busy={servers === undefined}
          aria-label={servers === undefined ? "Онлайн загружается" : undefined}>
          <img src={online} width="41" height="41" alt="" />
          <div>
            <div class="online__label">Сейчас играют:</div>
            <div class="online__count">
              {totalPlayers === undefined ? <Skeleton width={50} height={13} />
                : <><strong>{playerCount.format(totalPlayers)}</strong> <span>чел.</span></>}
            </div>
          </div>
        </div>
      </aside>

      <main class={selectedNews ? "workspace workspace--reader" : "workspace"} aria-label={selectedNews ? "Чтение новости" : "Главная"}>
        {selectedNews ? (
          <>
            <header class="news-toolbar">
              <button type="button" class="button" onClick={closeNews}>Назад</button>
              <a class="button" href={`https://nova-rp.com/news/${encodeURIComponent(selectedNews.slug)}`}
                target="_blank" rel="noopener noreferrer" onClick={openInBrowser}>Открыть ссылку</a>
            </header>
            <NewsArticle key={selectedNews.id} item={selectedNews} bodies={bodies} articleRef={articleRef} />
          </>
        ) : (
          <>
            <div class="main-row">
              <NewsArticle item={latestNews} bodies={bodies} loaded={news !== undefined}
                onOpen={openNews} previewButtonRef={previewButtonRef} />
              <button type="button" class="button account" disabled>Войти в аккаунт</button>
            </div>
            <NewsGallery items={news ?? []} loading={news === undefined} onSelect={openNews} />
          </>
        )}
        <footer class="actions" hidden={!!selectedNews}>
          <ServerPicker servers={servers} selected={selectedServer} onSelect={(id) => {
            setServerId(id);
            savePreference(serverPreference, String(id));
          }} />
          <GameLaunch serverId={selectedServer?.id ?? serverId ?? 2}
            openSettings={() => settingsRef.current?.showModal()} />
        </footer>
      </main>
      <SettingsDialog dialogRef={settingsRef} />
    </div>
  );
}
