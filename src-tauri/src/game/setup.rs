use super::{Activity, GameResult, GameRuntime, error, windows};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io,
    time::{Duration, Instant},
};
use tauri::{Manager, State, Window, ipc::Channel};
use tempfile::{Builder, TempPath};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

const SETUP_URL: &str = "https://cdn.rgsvc.io/public/files/RAGEMultiplayer_Setup.exe";
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;

pub(super) struct PreparedInstaller {
    path: TempPath,
    digest: [u8; 32],
}

#[derive(Serialize)]
pub struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

pub(super) fn download_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::custom(|redirect| {
            let url = redirect.url();
            if redirect.previous().len() >= 4
                || url.scheme() != "https"
                || !matches!(
                    url.host_str(),
                    Some("cdn.rgsvc.io" | "cdn-r2.rgsvc.io" | "cdn.rage.mp")
                )
                || url.port_or_known_default() != Some(443)
            {
                redirect.error("Unexpected RAGE Multiplayer installer redirect")
            } else {
                redirect.follow()
            }
        }))
        .build()
        .expect("error while creating the RAGE Multiplayer download client")
}

#[tauri::command]
pub async fn download_rage_mp(
    app: tauri::AppHandle,
    runtime: State<'_, GameRuntime>,
    progress: Channel<DownloadProgress>,
) -> GameResult<()> {
    let cancel = CancellationToken::new();
    let _operation = runtime.begin(Activity::Download(cancel.clone()))?;
    if runtime
        .installer
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|installer| installer.path.is_file())
    {
        return Ok(());
    }

    let download = async {
        let directory = app
            .path()
            .app_cache_dir()
            .map_err(|_| error("download", "Папка загрузок недоступна."))?;
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(|_| error("download", "Не удалось создать папку загрузок."))?;
        let temporary = Builder::new()
            .prefix("rage-mp-setup-")
            .suffix(".exe")
            .tempfile_in(directory)
            .map_err(|_| error("download", "Не удалось создать файл установщика."))?;
        let (file, path) = temporary.into_parts();
        let mut file = tokio::fs::File::from_std(file);
        let mut response = runtime
            .installer_client
            .get(SETUP_URL)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| error("download", "Не удалось скачать установщик с сайта RAGE MP."))?;

        let total = response.content_length();
        if total.is_some_and(|size| size > MAX_INSTALLER_BYTES) {
            return Err(error("download", "Установщик превышает допустимый размер."));
        }
        let mut received = 0;
        let mut digest = Sha256::new();
        let mut last_update = Instant::now();
        let _ = progress.send(DownloadProgress { received, total });
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| error("download", "Загрузка установщика прервана."))?
        {
            received += chunk.len() as u64;
            if received > MAX_INSTALLER_BYTES {
                return Err(error("download", "Установщик превышает допустимый размер."));
            }
            file.write_all(&chunk)
                .await
                .map_err(|_| error("download", "Не удалось записать установщик."))?;
            digest.update(&chunk);
            if last_update.elapsed() >= Duration::from_millis(100) {
                let _ = progress.send(DownloadProgress { received, total });
                last_update = Instant::now();
            }
        }
        file.flush()
            .await
            .map_err(|_| error("download", "Не удалось завершить запись установщика."))?;
        drop(file);
        if total.is_some_and(|expected| expected != received) || !windows::is_executable(&path) {
            return Err(error(
                "invalid_installer",
                "Загружен неполный или некорректный установщик.",
            ));
        }
        let _ = progress.send(DownloadProgress { received, total });
        *runtime.installer.lock().unwrap() = Some(PreparedInstaller {
            path,
            digest: digest.finalize().into(),
        });
        Ok(())
    };

    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(error("canceled", "Загрузка отменена.")),
        result = download => result,
    }
}

#[tauri::command]
pub fn cancel_rage_mp_download(runtime: State<'_, GameRuntime>) {
    if let Some(Activity::Download(cancel)) = &*runtime.activity.lock().unwrap() {
        cancel.cancel();
    }
}

#[tauri::command]
pub async fn run_rage_mp_installer(
    window: Window,
    runtime: State<'_, GameRuntime>,
) -> GameResult<()> {
    let _operation = runtime.begin(Activity::Installer)?;
    let (path, expected_digest) = runtime
        .installer
        .lock()
        .unwrap()
        .as_ref()
        .filter(|installer| installer.path.is_file())
        .map(|installer| (installer.path.to_path_buf(), installer.digest))
        .ok_or_else(|| error("no_installer", "Установщик не найден. Скачайте его снова."))?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut digest = Sha256::new();
        let mut file = File::open(&path)
            .map_err(|_| error("no_installer", "Установщик недоступен. Скачайте его снова."))?;
        if io::copy(&mut file, &mut digest).is_err()
            || <[u8; 32]>::from(digest.finalize()) != expected_digest
        {
            return Err(error(
                "no_installer",
                "Файл установщика изменился. Скачайте его снова.",
            ));
        }
        drop(file);
        windows::open_with_windows(&window, &path)
    })
    .await
    .map_err(|_| error("spawn", "Не удалось открыть установщик RAGE MP."))?;
    if matches!(&result, Err(error) if error.code == "no_installer") {
        runtime.installer.lock().unwrap().take();
    }
    result
}
