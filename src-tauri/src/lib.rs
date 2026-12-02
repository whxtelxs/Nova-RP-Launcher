use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::time::Duration;

#[cfg(windows)]
mod game;
#[cfg(windows)]
use tauri::Manager;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct GameServer {
    id: u32,
    name: String,
    players: u32,
    max_players: u32,
    is_online: bool,
    #[cfg(windows)]
    #[serde(skip_serializing)]
    ip: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct NewsCategory {
    name: String,
}

#[derive(Deserialize, Serialize)]
struct NewsItem {
    id: u32,
    #[serde(rename(deserialize = "url", serialize = "slug"))]
    slug: String,
    title: String,
    lead: Option<String>,
    description: Option<String>,
    img: Option<String>,
    img_preview: Option<String>,
    date: Option<String>,
    date_iso: Option<String>,
    category: Option<NewsCategory>,
}

#[derive(Deserialize)]
struct NewsFeed {
    data: Vec<NewsItem>,
}

#[derive(Deserialize, Serialize)]
struct NewsArticle {
    content: Option<String>,
}

async fn request_json<T: DeserializeOwned>(request: reqwest::RequestBuilder) -> Result<T, String> {
    let response = request
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| error.to_string())?;

    response.json().await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_servers(
    client: tauri::State<'_, reqwest::Client>,
    app: tauri::AppHandle,
) -> Result<Vec<GameServer>, String> {
    let servers =
        request_json::<Vec<GameServer>>(client.get("https://api.novarp.games/servers")).await?;
    #[cfg(windows)]
    app.state::<game::GameRuntime>().remember_servers(&servers);
    #[cfg(not(windows))]
    drop(app);
    Ok(servers)
}

#[tauri::command]
async fn fetch_news(client: tauri::State<'_, reqwest::Client>) -> Result<Vec<NewsItem>, String> {
    let feed: NewsFeed = request_json(client.get("https://api.novarp.games/news")).await?;
    Ok(feed.data.into_iter().take(4).collect())
}

#[tauri::command]
async fn fetch_news_article(
    client: tauri::State<'_, reqwest::Client>,
    slug: String,
) -> Result<NewsArticle, String> {
    if slug.is_empty()
        || !slug
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("Invalid news slug".into());
    }

    request_json(client.get(format!("https://api.novarp.games/news/{slug}"))).await
}

pub fn run() {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .expect("error while creating the HTTP client");

    let app = tauri::Builder::default()
        .manage(client)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let _ = webview.window().show();
            }
        });
    #[cfg(windows)]
    let app = app
        .on_window_event(|window, event| {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
            };
            use windows_core::Interface;

            let tauri::WindowEvent::Focused(focused) = event else {
                return;
            };
            let Some(view) = window.get_webview_window(window.label()) else {
                return;
            };
            let level = if *focused {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            };
            let _ = view.with_webview(move |platform| unsafe {
                if let Ok(core) = platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_19>())
                {
                    let _ = core.SetMemoryUsageTargetLevel(level);
                }
            });
        })
        .manage(game::GameRuntime::new())
        .invoke_handler(tauri::generate_handler![
            fetch_servers,
            fetch_news,
            fetch_news_article,
            game::detect_rage_mp,
            game::choose_rage_mp_directory,
            game::launch_rage_mp,
            game::setup::download_rage_mp,
            game::setup::cancel_rage_mp_download,
            game::setup::run_rage_mp_installer,
        ]);
    #[cfg(not(windows))]
    let app = app.invoke_handler(tauri::generate_handler![
        fetch_servers,
        fetch_news,
        fetch_news_article
    ]);
    app.plugin(
        tauri_plugin_opener::Builder::new()
            .open_js_links_on_click(false)
            .build(),
    )
    .plugin(tauri_plugin_dialog::init())
    .run(tauri::generate_context!())
    .expect("error while running the Nova RP Launcher");
}
