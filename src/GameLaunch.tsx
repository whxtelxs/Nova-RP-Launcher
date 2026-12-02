import { Channel, invoke } from "@tauri-apps/api/core";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import logo from "./assets/nova-logo.png";
import { Skeleton } from "./Skeleton";
import "./Modal.css";
import "./GameLaunch.css";

type Operation = "launch" | "download" | "installer";
type DownloadProgress = { received: number; total: number | null };
export type RageInstallation = { status: "ready" | "chosen_missing"; path: string } | { status: "not_found" };
type LaunchResult = { status: "started" } | { status: "direct_connect"; address: string };

type Flow =
  | { phase: "idle" | "launching" | "missing" | "missing_path" | "ready" | "installing" | "installation_started" }
  | { phase: "downloading"; progress?: DownloadProgress; cancelling?: boolean }
  | { phase: "direct_connect"; address: string }
  | { phase: "error"; message: string; operation: Operation };

export function gameError(error: unknown, fallback: string) {
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return fallback;
}

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

const megabytes = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });
const inMegabytes = (bytes: number) => megabytes.format(bytes / 1_000_000);

export function GameLaunch({ serverId, openSettings }: { serverId: number; openSettings: () => void }) {
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });
  const [copyStatus, setCopyStatus] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const cooldown = useRef<number>();
  const showDialog = flow.phase !== "idle" && flow.phase !== "launching";
  const lastView = useRef<Flow>(flow);
  const view = showDialog ? flow : lastView.current;
  const busy = view.phase === "downloading" || view.phase === "installing";

  useLayoutEffect(() => {
    if (showDialog) lastView.current = flow;
  }, [showDialog, flow]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (showDialog && !element?.open) element?.showModal();
    if (!showDialog && element?.open) element.close();
    if (showDialog && element?.open && !element.contains(document.activeElement)) {
      element.querySelector<HTMLElement>(".game-dialog__stage h2")?.focus({ preventScroll: true });
    }
  }, [showDialog, flow.phase]);

  useLayoutEffect(() => {
    if (flow.phase !== "idle" || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (!document.querySelector("dialog[open]")) playButton.current?.focus({ preventScroll: true });
  }, [flow.phase]);

  useEffect(() => () => window.clearTimeout(cooldown.current), []);

  async function launch() {
    setFlow({ phase: "launching" });
    setCopyStatus("");
    try {
      const result = await invoke<LaunchResult>("launch_rage_mp", { serverId });
      if (result.status === "direct_connect") {
        setFlow({ phase: "direct_connect", address: result.address });
      } else {
        cooldown.current = window.setTimeout(() => setFlow({ phase: "idle" }), 12_000);
      }
    } catch (error) {
      switch (errorCode(error)) {
        case "not_found": setFlow({ phase: "missing" }); break;
        case "chosen_missing": setFlow({ phase: "missing_path" }); break;
        case "elevation_cancelled": setFlow({ phase: "idle" }); break;
        default: setFlow({ phase: "error", operation: "launch", message: gameError(error, "Не удалось запустить RAGE MP.") });
      }
    }
  }

  async function download() {
    setFlow({ phase: "downloading" });
    const progress = new Channel<DownloadProgress>();
    progress.onmessage = (update) => {
      setFlow((current) => current.phase === "downloading" ? { ...current, progress: update } : current);
    };
    try {
      await invoke("download_rage_mp", { progress });
      setFlow({ phase: "ready" });
    } catch (error) {
      if (errorCode(error) === "canceled") setFlow({ phase: "missing" });
      else setFlow({ phase: "error", operation: "download", message: gameError(error, "Не удалось скачать RAGE MP.") });
    }
  }

  async function cancelDownload() {
    if (flow.phase !== "downloading" || flow.cancelling) return;
    setFlow({ ...flow, cancelling: true });
    try {
      await invoke("cancel_rage_mp_download");
    } catch {
      setFlow((current) => current.phase === "downloading" ? { ...current, cancelling: false } : current);
    }
  }

  async function openInstaller() {
    setFlow({ phase: "installing" });
    try {
      await invoke("run_rage_mp_installer");
      setFlow({ phase: "installation_started" });
    } catch (error) {
      if (errorCode(error) === "elevation_cancelled") setFlow({ phase: "ready" });
      else setFlow({
        phase: "error",
        operation: errorCode(error) === "no_installer" ? "download" : "installer",
        message: gameError(error, "Не удалось открыть установщик RAGE MP."),
      });
    }
  }

  function chooseFolder() {
    dialog.current?.close();
    setFlow({ phase: "idle" });
    openSettings();
  }

  const heading = {
    idle: "", launching: "", missing: "RAGE MP не найден", missing_path: "Папка RAGE MP недоступна",
    downloading: "Скачивание RAGE MP", ready: "Установщик готов", installing: "Открываем установщик",
    installation_started: "Установщик открыт", direct_connect: "Подключение к серверу", error: "Не удалось выполнить действие",
  }[view.phase];

  return (
    <>
      <button type="button" class="button button--primary play" ref={playButton} aria-haspopup="dialog"
        disabled={flow.phase !== "idle"} onClick={launch}>
        {flow.phase === "launching" ? "Запуск…" : "Начать игру"}
      </button>
      {createPortal(<dialog class="launcher-modal game-dialog" ref={dialog} aria-labelledby="game-dialog-title"
        onCancel={(event) => {
          if (!busy) return;
          event.preventDefault();
          if (flow.phase === "downloading") void cancelDownload();
        }}
        onClose={() => {
          if (dialog.current?.open || !showDialog) return;
          restoreFocus.current = true;
          setFlow({ phase: "idle" });
        }}>
        <div class="game-dialog__panel" inert={!showDialog}>
          <div class="game-dialog__header">
            <img src={logo} width="74" height="19" alt="NOVA" />
            {!busy && (
              <button type="button" class="modal-close" aria-label="Закрыть" onClick={() => dialog.current?.close()}>
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                  stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="m4 4 8 8m0-8-8 8" />
                </svg>
              </button>
            )}
          </div>
          <div class="game-dialog__stage" key={view.phase}>
            <h2 id="game-dialog-title" tabIndex={-1}>{heading}</h2>
            {view.phase === "missing" && <p>Скачайте установщик RAGE MP или укажите папку уже установленного клиента.</p>}
            {view.phase === "missing_path" && <p>Проверьте диск или выберите другую папку с RAGE MP.</p>}
            {view.phase === "downloading" && (
              <div class="game-dialog__download">
                {view.progress?.total ? (
                  <progress aria-label="Скачивание RAGE MP" max={view.progress.total} value={view.progress.received} />
                ) : <Skeleton height={5} />}
                <p>{view.cancelling ? "Отмена…" : view.progress ? inMegabytes(view.progress.received)
                  + (view.progress.total ? ` / ${inMegabytes(view.progress.total)}` : "") : "Подключаемся…"}</p>
              </div>
            )}
            {view.phase === "ready" && <p>Откройте установщик. Когда установка завершится, снова нажмите «Начать игру».</p>}
            {view.phase === "installing" && <div role="status"><Skeleton height={5} /></div>}
            {view.phase === "installation_started" && <p>Завершите установку RAGE MP, затем снова нажмите «Начать игру».</p>}
            {view.phase === "direct_connect" && (
              <>
                <p>RAGE MP запущен. В Direct Connect введите адрес выбранного сервера.</p>
                <code class="game-dialog__address">{view.address}</code>
                <p class="game-dialog__copy-status" role="status">{copyStatus}</p>
              </>
            )}
            {view.phase === "error" && <p role="alert">{view.message}</p>}
            {view.phase !== "installing" && (
              <div class="game-dialog__actions">
                {(view.phase === "missing" || view.phase === "missing_path") && (
                  <button type="button" class={view.phase === "missing_path" ? "button button--primary" : "button"}
                    onClick={chooseFolder}>Указать папку</button>
                )}
                {view.phase === "missing" && <button type="button" class="button button--primary" onClick={download}>Скачать RAGE MP</button>}
                {view.phase === "downloading" && (
                  <button type="button" class="button" disabled={view.cancelling} onClick={cancelDownload}>Отменить загрузку</button>
                )}
                {view.phase === "ready" && <button type="button" class="button button--primary" onClick={openInstaller}>Открыть установщик</button>}
                {view.phase === "installation_started" && (
                  <button type="button" class="button button--primary" onClick={() => dialog.current?.close()}>Готово</button>
                )}
                {view.phase === "error" && <button type="button" class="button button--primary"
                  onClick={view.operation === "download" ? download : view.operation === "installer" ? openInstaller : launch}>Повторить</button>}
                {view.phase === "direct_connect" && (
                  <button type="button" class="button button--primary" onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(view.address);
                      setCopyStatus("Адрес скопирован");
                    } catch {
                      setCopyStatus("Не удалось скопировать адрес");
                    }
                  }}>Скопировать адрес</button>
                )}
              </div>
            )}
          </div>
        </div>
      </dialog>, document.body)}
    </>
  );
}
