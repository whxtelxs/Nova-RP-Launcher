import { invoke } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { preloadCover, useCover } from "./useCover";
import { Skeleton } from "./Skeleton";
import { retryRequest } from "./retryRequest";

type NewsItem = {
  id: number;
  slug: string;
  title: string;
  lead: string | null;
  description: string | null;
  img: string | null;
  img_preview: string | null;
  date: string | null;
  date_iso: string | null;
  category: { name: string } | null;
};

const articleMarkup = {
  ALLOWED_TAGS: ["p", "div", "br", "b", "strong", "i", "em", "u", "s", "ul", "ol", "li", "blockquote", "h2", "h3", "h4", "hr"],
  ALLOWED_ATTR: [],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

const newsCacheKey = "nova-rp.news.v1";
const articleMaxAge = 24 * 60 * 60 * 1000;
const articleRequests = new Map<string, Promise<string>>();
const blockTags = new Set(["P", "DIV", "BLOCKQUOTE", "UL", "OL", "H2", "H3", "H4", "HR"]);

function normalizeArticleFlow(source: DocumentFragment | Element) {
  const nodes = Array.from(source.childNodes);
  let paragraph: HTMLParagraphElement | undefined;
  let pendingBreak = false;

  for (const node of nodes) {
    if (node instanceof HTMLBRElement) {
      if (pendingBreak) paragraph = undefined;
      pendingBreak = !!paragraph;
      node.remove();
      continue;
    }

    if (node instanceof Element && blockTags.has(node.tagName)) {
      paragraph = undefined;
      pendingBreak = false;
      if (node.matches("div, blockquote")) normalizeArticleFlow(node);
      if (node.textContent?.trim() || node.tagName === "HR") source.append(node);
      else node.remove();
      continue;
    }

    if (!node.textContent?.trim() && (!paragraph || pendingBreak)) {
      node.remove();
      continue;
    }
    if (!paragraph) {
      paragraph = document.createElement("p");
      source.append(paragraph);
    }
    if (pendingBreak) paragraph.append(document.createElement("br"));
    pendingBreak = false;
    paragraph.append(node);
  }
}

function formatArticle(markup: string) {
  const fragment = DOMPurify.sanitize(markup, { ...articleMarkup, RETURN_DOM_FRAGMENT: true });
  normalizeArticleFlow(fragment);
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}

function updateScrollEdges(viewport: HTMLDivElement) {
  const { scrollTop, scrollHeight, clientHeight } = viewport;
  viewport.toggleAttribute("data-scroll-above", scrollTop > 1);
  viewport.toggleAttribute("data-scroll-below", scrollHeight - clientHeight - scrollTop > 1);
}

function loadArticle(slug: string) {
  const cached = articleRequests.get(slug);
  if (cached) return cached;

  const request = invoke<{ content: string | null }>("fetch_news_article", { slug })
    .then(({ content }) => content ?? "")
    .finally(() => articleRequests.delete(slug));
  articleRequests.set(slug, request);
  return request;
}

type StoredArticle = { version: string; raw: string; checkedAt: number };
type CachedArticle = StoredArticle & { body: string };
type StoredNews = { items?: NewsItem[]; articles: StoredArticle[] };

function articleVersion(item: NewsItem) {
  return JSON.stringify(item);
}

function readNews(): StoredNews {
  try {
    const saved: StoredNews = JSON.parse(localStorage.getItem(newsCacheKey) ?? "null");
    if (Array.isArray(saved?.items) && Array.isArray(saved.articles)) {
      const items = saved.items.filter(item => item && typeof item.slug === "string").slice(0, 4);
      const versions = new Set(items.map(articleVersion));
      const articles = saved.articles.filter(article => article && versions.has(article.version)
        && typeof article.raw === "string" && Number.isFinite(article.checkedAt)).slice(0, 4);
      return { items, articles };
    }
  } catch {
    return { articles: [] };
  }
  return { articles: [] };
}

export function useNews() {
  const [saved] = useState(readNews);
  const [items, setItems] = useState(saved.items);
  const [articles] = useState(() => new Map<string, CachedArticle>(saved.articles.map(article => [
    article.version, { ...article, body: formatArticle(article.raw) },
  ])));
  const [bodies, setBodies] = useState(() => new Map(
    Array.from(articles, ([version, article]) => [version, article.body]),
  ));

  useEffect(() => retryRequest(() => invoke<NewsItem[]>("fetch_news"), latest => {
    const recent = latest.slice(0, 4);
    setItems(current => JSON.stringify(current) === JSON.stringify(recent) ? current : recent);
  }), []);

  useEffect(() => {
    if (!items) return;
    let active = true;
    const stop: Array<() => void> = [];
    const versions = new Set(items.map(articleVersion));
    const current = articles;
    for (const version of current.keys()) if (!versions.has(version)) current.delete(version);

    function save() {
      setBodies(new Map(Array.from(current, ([version, article]) => [version, article.body])));
      try {
        const articles = Array.from(current.values(), ({ version, raw, checkedAt }) => ({ version, raw, checkedAt }));
        localStorage.setItem(newsCacheKey, JSON.stringify({ items, articles }));
      } catch {
        return;
      }
    }

    function queueArticle(item: NewsItem, afterAttempt?: () => void) {
      const version = articleVersion(item);
      const cached = current.get(version);
      if (cached && Date.now() - cached.checkedAt < articleMaxAge) {
        afterAttempt?.();
        return;
      }
      stop.push(retryRequest(() => loadArticle(item.slug).finally(() => {
        afterAttempt?.();
        afterAttempt = undefined;
      }), raw => {
        current.set(version, { version, raw, checkedAt: Date.now(), body: formatArticle(raw) });
        save();
      }));
    }

    function queueRemaining() {
      if (!active || !items) return;
      for (const item of items) {
        preloadCover(item.img, 850);
      }
      for (const item of items.slice(1)) queueArticle(item);
    }

    save();
    if (items[0]) queueArticle(items[0], queueRemaining);
    return () => {
      active = false;
      stop.forEach(cancel => cancel());
    };
  }, [items, articles]);

  return { items, bodies };
}

function NewsCover({ source }: { source: string | null }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const cover = useCover(source, 210);
  if (!source?.startsWith("https://") || state === "failed") {
    return null;
  }
  return (
    <>
      {state === "loading" && <Skeleton class="skeleton--cover gallery__placeholder" />}
      {cover && <img class={state === "ready" ? "gallery__image gallery__image--ready" : "gallery__image"}
        src={cover} alt="" width="197" height="132"
        onLoad={() => setState("ready")} onError={() => setState("failed")} />}
    </>
  );
}

export function NewsGallery({ items, loading, onSelect }: {
  items: NewsItem[];
  loading: boolean;
  onSelect: (id: number) => void;
}) {
  if (loading) {
    return <div class="gallery" aria-hidden="true">
      {[0, 1, 2, 3].map((index) => <Skeleton class="skeleton--cover" key={index} />)}
    </div>;
  }
  if (items.length === 0) return null;

  return (
    <div class="gallery" aria-label="Последние новости">
      {items.map((item) => {
        const image = item.img_preview || item.img;
        return (
          <button type="button" class="gallery__item" key={item.id} aria-label={item.title}
            onClick={() => onSelect(item.id)}>
            <NewsCover key={image} source={image} />
          </button>
        );
      })}
    </div>
  );
}

type NewsArticleProps = {
  item: NewsItem | undefined;
  bodies: ReadonlyMap<string, string>;
  loaded?: boolean;
} & (
  | { articleRef: RefObject<HTMLDivElement>; onOpen?: never; previewButtonRef?: never }
  | { articleRef?: never; onOpen: (id: number) => void; previewButtonRef: RefObject<HTMLButtonElement> }
);

export function NewsArticle({ item, bodies, articleRef, loaded, onOpen, previewButtonRef }: NewsArticleProps) {
  const body = item ? bodies.get(articleVersion(item)) : undefined;
  const scrollThumb = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number>();
  const articleFlow = useRef<HTMLDivElement>(null);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const cleanedBody = body ?? "";
  const art = useCover(item?.img, onOpen ? 700 : 850);

  useLayoutEffect(() => {
    const viewport = articleRef?.current;
    const flow = articleFlow.current;
    if (!viewport || !flow) return;
    updateScrollEdges(viewport);
    const observer = new ResizeObserver(() => updateScrollEdges(viewport));
    observer.observe(viewport);
    observer.observe(flow);
    return () => observer.disconnect();
  }, [articleRef]);

  function showScrollThumb(event: Event) {
    const viewport = event.currentTarget as HTMLDivElement;
    updateScrollEdges(viewport);
    const thumb = scrollThumb.current;
    const { clientHeight, scrollHeight, scrollTop } = viewport;
    if (!thumb || scrollHeight <= clientHeight) return;

    const track = clientHeight - 16;
    const height = Math.max(22, track * clientHeight / scrollHeight);
    const offset = (track - height) * scrollTop / (scrollHeight - clientHeight);
    thumb.style.height = `${height}px`;
    thumb.style.transform = `translateY(${offset}px)`;
    thumb.dataset.visible = "true";

    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => { delete thumb.dataset.visible; }, 700);
  }

  const title = item?.title ?? "Новости";
  const lead = item?.lead || item?.description;
  const feedLoading = !item && !loaded;
  const articleLoading = !!item && body === undefined;

  return (
    <article class={onOpen ? "news news--preview" : "news news--reader"}
      aria-labelledby={feedLoading ? undefined : "news-title"}
      aria-label={feedLoading ? "Новости загружаются" : undefined} aria-busy={feedLoading || articleLoading}>
      {art && (
        <div class="news__art" aria-hidden="true"><img src={art} alt="" /></div>
      )}
      <div class="news__content" ref={articleRef} tabIndex={onOpen ? undefined : 0} aria-labelledby={onOpen ? undefined : "news-title"}
        role={onOpen ? undefined : "region"} onScroll={onOpen ? undefined : showScrollThumb}>
        <div class="news__flow" ref={articleFlow}>
          {feedLoading ? (
            <div class="news__skeleton-heading" aria-hidden="true">
              <Skeleton width="49%" height={20} />
              <Skeleton width="66%" height={11} />
              <div><Skeleton width={66} height={23} /><Skeleton width={58} height={23} /></div>
            </div>
          ) : <h1 id="news-title">{title}</h1>}
          {lead && <p class="news__subtitle">{lead}</p>}
          {item && (
            <div class="news__metadata">
              {item.date && <time dateTime={item.date_iso ?? undefined}>{item.date}</time>}
              {item.category?.name && <span>{item.category.name}</span>}
            </div>
          )}
          {cleanedBody && <div class="news__body" dangerouslySetInnerHTML={{ __html: cleanedBody }} />}
          {!item && loaded && <p class="news__message" role="status">Пока нет новостей</p>}
          {(feedLoading || articleLoading) && (
            <div class="news__skeleton-body" aria-hidden="true">
              {["94%", "88%", "64%", "91%", "76%", "49%"].map((width) => (
                <Skeleton key={width} width={width} height={9} />
              ))}
            </div>
          )}
          {item && body === "" && <p class="news__message">Текст статьи пока недоступен.</p>}
        </div>
      </div>
      {onOpen && item && (
        <>
          <div class="news__fade" aria-hidden="true" />
          <div class="news__preview-action">
            <button type="button" class="button news__open" ref={previewButtonRef}
              onClick={() => onOpen(item.id)}>Открыть новость</button>
          </div>
        </>
      )}
      {!onOpen && (
        <>
          <div class="news__scroll-shadow news__scroll-shadow--top" aria-hidden="true" />
          <div class="news__scroll-shadow news__scroll-shadow--bottom" aria-hidden="true" />
          <div class="news__thumb" ref={scrollThumb} aria-hidden="true" />
        </>
      )}
    </article>
  );
}
