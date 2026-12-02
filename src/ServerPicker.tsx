import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "preact/hooks";
import { Skeleton } from "./Skeleton";
import { retryRequest } from "./retryRequest";
import chevron from "./assets/chevron.svg";

type GameServer = {
  id: number;
  name: string;
  players: number;
  maxPlayers: number;
  isOnline: boolean;
};

const serverRefreshInterval = 5 * 60 * 1000;

export const playerCount = new Intl.NumberFormat("ru-RU");

export function useServers() {
  const [servers, setServers] = useState<GameServer[]>();
  useEffect(() => retryRequest(() => invoke<GameServer[]>("fetch_servers"), setServers, serverRefreshInterval), []);

  return servers;
}

function serverLoad(server: GameServer) {
  return `${playerCount.format(server.players)} / ${playerCount.format(server.maxPlayers)}`;
}

function LoadingServer() {
  return (
    <span class="server-picker__summary" aria-hidden="true">
      <span class="server-picker__headline">
        <Skeleton class="skeleton--dot" width={8} height={8} />
        <Skeleton width={62} height={10} />
      </span>
      <span class="server-picker__muted"><Skeleton width={83} height={8} /></span>
    </span>
  );
}

export function ServerPicker({ servers, selected, onSelect }: {
  servers: GameServer[] | undefined;
  selected: GameServer | undefined;
  onSelect: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) setOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (pickerRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
      setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const status = selected
    ? (selected.isOnline ? serverLoad(selected) : "Недоступен")
    : "Список пуст";
  const loading = servers === undefined;

  return (
    <div class="server-picker" ref={pickerRef}>
      <button
        type="button"
        ref={triggerRef}
        class="button server-picker__trigger"
        aria-expanded={open}
        aria-controls="server-options"
        aria-label={loading ? "Серверы загружаются" : undefined}
        onClick={() => setOpen(!open)}
      >
        {loading ? <LoadingServer /> : <span class="server-picker__summary">
          <span class="server-picker__headline">
            <span class="server-status" data-online={!!selected?.isOnline} aria-hidden="true" />
            <span class="server-picker__name">{selected?.name ?? "Серверы"}</span>
          </span>
          <span class="server-picker__muted">{status}</span>
        </span>}
        <img class="server-picker__chevron" src={chevron} alt="" width="16" height="16" />
      </button>

      <div id="server-options" class="server-picker__options" role="group" aria-label="Серверы"
        aria-busy={loading} inert={!open}>
        {loading ? [0, 1, 2].map((row) => (
          <div class="server-picker__option" key={row}><LoadingServer /></div>
        )) : !servers?.length && <p class="server-picker__notice">{status}</p>}
        {servers?.map((server) => (
          <button
            type="button"
            key={server.id}
            class="server-picker__option"
            aria-pressed={server.id === selected?.id}
            onClick={() => {
              onSelect(server.id);
              triggerRef.current?.focus();
              setOpen(false);
            }}
          >
            <span class="server-picker__summary">
              <span class="server-picker__headline">
                <span class="server-status" data-online={server.isOnline} aria-hidden="true" />
                <span class="server-picker__name">{server.name}</span>
              </span>
              <span class="server-picker__muted">{server.isOnline ? serverLoad(server) : "Недоступен"}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
