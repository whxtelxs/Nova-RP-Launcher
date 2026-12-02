import { useEffect, useState } from "preact/hooks";

const covers = new Map<string, Promise<Blob>>();
const coverCacheName = "nova-news-covers-v1";
let decoding = Promise.resolve();

async function resizeCover(source: string, width: number) {
  const response = await fetch(source, { credentials: "omit", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Cover unavailable");
  const original = await response.blob();
  const resize = async () => {
    const image = await createImageBitmap(original, { resizeWidth: width, resizeQuality: "high" });
    try {
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas unavailable");
      context.drawImage(image, 0, 0);
      return await canvas.convertToBlob({ type: "image/webp", quality: 0.94 });
    } finally {
      image.close();
    }
  };
  const result = decoding.then(resize);
  decoding = result.then(() => {}, () => {});
  return result;
}

async function loadCover(source: string, width: number) {
  const url = new URL("/__nova_news_cover", window.location.origin);
  url.searchParams.set("source", source);
  url.searchParams.set("width", String(width));
  const cache = await window.caches?.open(coverCacheName).catch(() => undefined);
  const saved = await cache?.match(url.href).catch(() => undefined);
  if (saved) {
    try { return await saved.blob(); } catch {}
  }

  const cover = await resizeCover(source, width);
  if (cache) {
    void cache.put(url.href, new Response(cover)).then(async () => {
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - 18)).map(key => cache.delete(key)));
    }).catch(() => {});
  }
  return cover;
}

function getCover(source: string, width: number) {
  const key = width + ":" + source;
  const existing = covers.get(key);
  if (existing) return existing;
  const pending = loadCover(source, width);
  covers.set(key, pending);
  if (covers.size > 12) {
    const oldest = covers.keys().next();
    if (!oldest.done) covers.delete(oldest.value);
  }
  void pending.catch(() => { if (covers.get(key) === pending) covers.delete(key); });
  return pending;
}

export function preloadCover(source: string | null | undefined, cssWidth: number) {
  if (source?.startsWith("https://")) {
    void getCover(source, Math.ceil(cssWidth * window.devicePixelRatio)).catch(() => {});
  }
}

export function useCover(source: string | null | undefined, cssWidth: number) {
  const width = Math.ceil(cssWidth * window.devicePixelRatio);
  const [cover, setCover] = useState<{ key: string; url: string }>();
  const key = width + ":" + source;
  useEffect(() => {
    if (!source?.startsWith("https://")) return;
    let active = true;
    let url: string | undefined;
    getCover(source, width).then(blob => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setCover({ key, url });
    }, () => {
      if (active) setCover({ key, url: source });
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, source, width]);
  return cover?.key === key ? cover.url : undefined;
}
