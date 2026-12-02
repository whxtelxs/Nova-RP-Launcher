pub(crate) mod setup;
mod windows;

use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{State, Window};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Serialize)]
pub struct GameError {
    code: &'static str,
    message: String,
}

type GameResult<T> = Result<T, GameError>;

fn error(code: &'static str, message: impl Into<String>) -> GameError {
    GameError {
        code,
        message: message.into(),
    }
}

#[derive(Serialize)]
#[serde(tag = "status", content = "path", rename_all = "snake_case")]
pub enum Installation {
    Ready(PathBuf),
    ChosenMissing(PathBuf),
    NotFound,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LaunchResult {
    Started,
    DirectConnect { address: String },
}

enum Activity {
    Download(CancellationToken),
    Launch,
    Installer,
}

pub struct GameRuntime {
    activity: Mutex<Option<Activity>>,
    installer: Mutex<Option<setup::PreparedInstaller>>,
    last_launch: Mutex<Option<Instant>>,
    endpoints: Mutex<HashMap<u32, Endpoint>>,
    installer_client: reqwest::Client,
}

impl GameRuntime {
    pub fn new() -> Self {
        Self {
            activity: Mutex::new(None),
            installer: Mutex::new(None),
            last_launch: Mutex::new(None),
            endpoints: Mutex::new(HashMap::new()),
            installer_client: setup::download_client(),
        }
    }

    fn begin(&self, next: Activity) -> GameResult<ActivityGuard<'_>> {
        let mut activity = self.activity.lock().unwrap();
        if activity.is_some() {
            return Err(error("busy", "Дождитесь завершения текущей операции."));
        }
        *activity = Some(next);
        Ok(ActivityGuard(self))
    }

    pub fn remember_servers(&self, servers: &[super::GameServer]) {
        let endpoints = servers.iter().filter_map(|server| {
            let endpoint = Endpoint::parse(server.ip.as_deref()?)?;
            Some((server.id, endpoint))
        });
        *self.endpoints.lock().unwrap() = endpoints.collect();
    }

    fn endpoint(&self, server_id: u32) -> Option<Endpoint> {
        self.endpoints
            .lock()
            .unwrap()
            .get(&server_id)
            .cloned()
            .or_else(|| {
                let address = match server_id {
                    2 => "newera.nova-rp.com:22005",
                    5 => "mirage.nova-rp.com:22005",
                    6 => "horizon.nova-rp.com:22005",
                    _ => return None,
                };
                Endpoint::parse(address)
            })
    }
}

struct ActivityGuard<'a>(&'a GameRuntime);

impl Drop for ActivityGuard<'_> {
    fn drop(&mut self) {
        *self.0.activity.lock().unwrap() = None;
    }
}

#[derive(Clone)]
struct Endpoint {
    host: String,
    port: u16,
}

impl Endpoint {
    fn parse(address: &str) -> Option<Self> {
        let (host, port) = address.rsplit_once(':')?;
        let host = host.to_ascii_lowercase();
        let port = port.parse::<u16>().ok().filter(|port| *port > 0)?;
        let valid_label = |label: &str| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        };
        if !host.ends_with(".nova-rp.com") || host.len() > 253 || !host.split('.').all(valid_label)
        {
            return None;
        }
        Some(Self { host, port })
    }
}

#[cfg(test)]
mod tests {
    use super::Endpoint;

    #[test]
    fn accepts_only_valid_nova_server_endpoints() {
        let endpoint = Endpoint::parse("Horizon.Nova-RP.com:22005").unwrap();
        assert_eq!(endpoint.host, "horizon.nova-rp.com");
        assert_eq!(endpoint.port, 22005);

        for invalid in [
            "horizon.nova-rp.com:0",
            "horizon.nova-rp.com:65536",
            "horizon.nova-rp.com:22005 --port 1234",
            "horizon.nova-rp.com.example.org:22005",
            "https://horizon.nova-rp.com:22005",
            "-horizon.nova-rp.com:22005",
        ] {
            assert!(Endpoint::parse(invalid).is_none(), "{invalid}");
        }
    }
}

#[tauri::command]
pub async fn detect_rage_mp(legacy_directory: Option<String>) -> GameResult<Installation> {
    tauri::async_runtime::spawn_blocking(move || windows::detect(legacy_directory))
        .await
        .map_err(|_| error("configuration", "Не удалось проверить папку RAGE MP."))?
}

#[tauri::command]
pub async fn choose_rage_mp_directory(window: Window) -> GameResult<Option<Installation>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut picker = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Выберите папку RAGE MP");
        if let Installation::Ready(path) = windows::discover() {
            picker = picker.set_directory(path);
        }
        let Some(chosen) = picker.blocking_pick_folder() else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|_| error("invalid_path", "Выберите локальную папку RAGE MP."))?;
        windows::save_directory(&path).map(Some)
    })
    .await
    .map_err(|_| error("configuration", "Не удалось открыть выбор папки."))?
}

#[tauri::command]
pub async fn launch_rage_mp(
    window: Window,
    server_id: u32,
    runtime: State<'_, GameRuntime>,
) -> GameResult<LaunchResult> {
    let _operation = runtime.begin(Activity::Launch)?;
    if runtime
        .last_launch
        .lock()
        .unwrap()
        .is_some_and(|last| last.elapsed() < Duration::from_secs(12))
    {
        return Err(error("busy", "RAGE MP уже запускается."));
    }
    let endpoint = runtime
        .endpoint(server_id)
        .ok_or_else(|| error("server", "Выберите сервер NOVA RP."))?;
    let owner = window.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || windows::start_client(&owner, endpoint))
            .await
            .map_err(|_| error("spawn", "Не удалось запустить RAGE MP."))??;

    *runtime.last_launch.lock().unwrap() = Some(Instant::now());
    if matches!(result, LaunchResult::Started) {
        let _ = window.minimize();
    }
    Ok(result)
}
