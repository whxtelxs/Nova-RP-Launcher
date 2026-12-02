import { openUrl } from "@tauri-apps/plugin-opener";
import { version } from "../package.json";
import logo from "./assets/nova-logo.png";
import discordLogo from "./assets/logo-media/discord-logo.png";
import telegramLogo from "./assets/logo-media/telegram-logo.png";
import vkLogo from "./assets/logo-media/vkusnyashka-logo.png";
import youtubeLogo from "./assets/logo-media/youtube-logo.png";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { gameError, type RageInstallation } from "./GameLaunch";
import { readPreference } from "./preferences";
import { Skeleton } from "./Skeleton";
import "./Modal.css";
import "./SettingsDialog.css";

const directoryKey = "nova-rp.rage-mp-directory";
const repositoryUrl = "https://github.com/whxtelxs/Nova-RP-Launcher";

const sections = ["Игра", "Соцсети", "О лаунчере"] as const;
const communities = [
  { name: "Discord", url: "https://discord.gg/nova5gta", icon: discordLogo },
  { name: "YouTube", url: "https://www.youtube.com/channel/UCIs-m_YBtVabslon9gKxlEQ", icon: youtubeLogo },
  { name: "ВКонтакте", url: "https://vk.ru/nova5rp", icon: vkLogo },
  { name: "Telegram", url: "https://t.me/nova5gta", icon: telegramLogo },
];

export function SettingsDialog({ dialogRef }: { dialogRef: RefObject<HTMLDialogElement> }) {
  const [section, setSection] = useState<(typeof sections)[number]>("Игра");
  const [linkError, setLinkError] = useState("");
  const [installation, setInstallation] = useState<RageInstallation | null>(null);
  const directory = installation && installation.status !== "not_found" ? installation.path : "";
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const pendingDetection = useRef<Promise<void>>();

  function refreshDirectory() {
    pendingDetection.current ??= invoke<RageInstallation>("detect_rage_mp", {
      legacyDirectory: readPreference(directoryKey),
    }).then(result => {
      setInstallation(result);
      setError("");
    }).catch(error => {
      setInstallation(current => current ?? { status: "not_found" });
      setError(gameError(error, "Не удалось проверить папку RAGE MP."));
    }).finally(() => { pendingDetection.current = undefined; });
    return pendingDetection.current;
  }

  useEffect(() => { void refreshDirectory(); }, []);

  async function chooseDirectory() {
    setChoosing(true);

    try {
      await pendingDetection.current;
      setError("");
      const selected = await invoke<RageInstallation | null>("choose_rage_mp_directory");
      if (selected) setInstallation(selected);
    } catch (error) {
      setError(gameError(error, "Не удалось выбрать папку RAGE MP."));
    } finally {
      setChoosing(false);
    }
  }

  async function openExternalLink(event: MouseEvent) {
    if (!isTauri() || !(event.currentTarget instanceof HTMLAnchorElement)) return;
    event.preventDefault();
    setLinkError("");
    try {
      await openUrl(event.currentTarget.href);
    } catch {
      setLinkError("Не удалось открыть ссылку в браузере.");
    }
  }

  return (
    <dialog
      class="launcher-modal settings-dialog"
      ref={dialogRef}
      aria-labelledby="settings-title"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          setSection("Игра");
          if (!choosing) void refreshDirectory();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div class="settings-dialog__layout">
        <aside class="settings-dialog__sidebar">
          <h2 id="settings-title">Настройки</h2>
          <nav class="settings-nav" aria-label="Разделы настроек">
            {sections.map((name) => (
              <button type="button" key={name} aria-current={section === name ? "page" : undefined}
                onClick={() => { setSection(name); setLinkError(""); }}>
                {name}
              </button>
            ))}
          </nav>
        </aside>

        <section class="settings-dialog__main" aria-labelledby="settings-section-title">
          <header class="settings-dialog__header">
            <h3 id="settings-section-title">{section}</h3>
            <button type="button" class="modal-close" aria-label="Закрыть настройки" onClick={() => dialogRef.current?.close()}>
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                <path d="m4 4 8 8m0-8-8 8" />
              </svg>
            </button>
          </header>

          <div class="settings-dialog__panel" key={section}>
            {section === "Игра" && <div class="settings-dialog__content">
              <div class="settings-dialog__row">
                <div class="settings-dialog__folder">
                  <span id="rage-directory-title">Папка RAGE MP</span>
                  <span class="settings-dialog__path" data-directory={directory ? "" : undefined} title={directory || undefined}
                    aria-label={installation ? undefined : "Проверка папки RAGE MP"} aria-busy={!installation} aria-live="polite">
                    {!installation ? <Skeleton width={132} height={10} /> : installation.status === "chosen_missing"
                      ? `Недоступна: ${directory}` : directory || "Папка не найдена"}
                  </span>
                </div>
                <button type="button" class="settings-dialog__choose" disabled={choosing || !installation} aria-describedby="rage-directory-title" onClick={chooseDirectory}>
                  {directory ? "Изменить" : "Выбрать папку"}
                </button>
              </div>
              {error && <p class="settings-dialog__error" role="alert">{error}</p>}
            </div>}
            {section === "Соцсети" && (
              <div class="settings-dialog__content">
                <div class="community-links">
                  {communities.map(({ name, url, icon }) => (
                    <a class="community-link" key={name} href={url} target="_blank" rel="noopener noreferrer"
                      onClick={openExternalLink}>
                      <img class="community-link__logo" src={icon} width="24" height="20" alt="" />
                      <span>{name}</span>
                    </a>
                  ))}
                </div>
                {linkError && <p class="settings-dialog__error" role="alert">{linkError}</p>}
              </div>
            )}
            {section === "О лаунчере" && (
              <div class="settings-dialog__content launcher-about">
                <img src={logo} width="105" height="27" alt="NOVA" />
                <h4>NOVA RP Launcher</h4>
                <p>Лаунчер для проекта NOVA Role Play.</p>
                <small>Версия {version}</small>
                <div class="launcher-about__footer">
                  <a class="button launcher-about__link" href={repositoryUrl} target="_blank" rel="noopener noreferrer"
                    onClick={openExternalLink}>GitHub</a>
                  {linkError && <p class="settings-dialog__error" role="alert">{linkError}</p>}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </dialog>
  );
}
