import Parser from "rss-parser";
import { supabaseAdmin } from "../../config/supabase";
import { FEED_SOURCES, FeedSource } from "../../config/feedSources";

interface Item {
  title: string;
  summary: string;
  url: string;
  image: string | null;
  source: string;
  published: string;
  score: number; // 0..1, how popular it already is
}

const parser = new Parser({ customFields: { item: [["media:content", "media"], ["media:thumbnail", "thumb"], ["content:encoded", "encoded"]] } });
const MAX_BYTES = 2_000_000;
const BLOCKED = /\b(sex|porn|nsfw|nude|naked|erotic|xxx|onlyfans|escort|hentai)\b/i;

const decode = (s: string) =>
  s
    .replace(/<\/(p|div|li|h\d)>|<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&quot;/g, '"')
    .replace(/&(apos|#x27);/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
/** Cuts at a sentence or word, never mid-word. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return stop > max * 0.5 ? cut.slice(0, stop + 1) : cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:]$/, "") + "…";
}

/** The part of the summary that the title doesn't already say, since a post shows the title and then the summary. */
export function withoutTitle(title: string, summary: string): string | null {
  const t = title.replace(/…$/, "").trim();
  const rest = summary.startsWith(t) ? summary.slice(t.length).replace(/^[\s.:;,–—-]+/, "") : summary;
  return rest.length > 15 ? clip(rest, 280) : null;
}

async function read(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Dambala-FeedReader/1.0", Accept: "*/*" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const c of res.body as any) {
    size += c.length;
    if (size > MAX_BYTES) throw new Error("response too large");
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}
const json = async (url: string) => JSON.parse(await read(url));

async function fetchSource(s: FeedSource): Promise<Item[]> {
  switch (s.kind) {
    case "rss": {
      const feed = await parser.parseString(await read(s.url));
      return feed.items.slice(0, 6).map((i: any) => {
        const html = i.encoded || i.content || "";
        const image = i.enclosure?.type?.startsWith("image") ? i.enclosure.url : i.media?.$?.url || i.thumb?.$?.url || /<img[^>]+src=["'](https:[^"']+)["']/i.exec(html)?.[1];
        return { title: decode(i.title || ""), summary: decode(i.contentSnippet || html), url: i.link || "", image: image || null, source: s.name, published: i.isoDate || new Date().toISOString(), score: 0.55 };
      });
    }
    case "devto":
      return (await json(`https://dev.to/api/articles?tag=${s.tag}&per_page=5&top=2`)).map((a: any) => ({
        title: a.title, summary: decode(a.description || ""), url: a.url, image: a.cover_image || null, source: "DEV Community", published: a.published_at, score: Math.min(1, 0.5 + (a.positive_reactions_count || 0) / 400),
      }));
    case "hackernews":
      return (await json("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=12")).hits
        .filter((x: any) => x.url && x.points > 80)
        .map((x: any) => ({ title: x.title, summary: "", url: x.url, image: null, source: "Hacker News", published: x.created_at, score: Math.min(1, 0.5 + x.points / 1200) }));
    case "mastodon":
      // Articles people are sharing right now, not individual members' own posts.
      return (await json(`https://${s.server}/api/v1/trends/links?limit=12`))
        .filter((l: any) => l.type === "link" && (!l.language || l.language.startsWith("en")))
        .map((l: any) => ({ title: decode(l.title), summary: decode(l.description || ""), url: l.url, image: l.image || null, source: l.provider_name || new URL(l.url).hostname, published: l.published_at || new Date().toISOString(), score: Math.min(1, 0.5 + Number(l.history?.[0]?.uses || 0) / 2000) }));
    case "bluesky":
      return (await json(`https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(s.actor)}&limit=8&filter=posts_no_replies`)).feed
        .filter((f: any) => !f.reason && !(f.post.labels || []).length)
        .map(({ post }: any) => {
          const text = decode(post.record.text || "").replace(/\s*https?:\/\/\S+$/, "");
          return { title: clip(text, 180), summary: text, url: `https://bsky.app/profile/${post.author.handle}/post/${post.uri.split("/").pop()}`, image: post.embed?.images?.[0]?.fullsize || post.embed?.external?.thumb || null, source: `@${post.author.handle} on Bluesky`, published: post.record.createdAt, score: Math.min(1, 0.5 + post.likeCount / 4000) };
        });
  }
}

let running = false;
/** One source at a time: slower, but peak memory stays at a single feed. */
export async function ingestFeeds(sources = FEED_SOURCES): Promise<{ added: number; failed: string[] }> {
  if (running) return { added: 0, failed: [] };
  running = true;
  let added = 0;
  const failed: string[] = [];
  try {
    for (const s of sources) {
      await new Promise((r) => setTimeout(r, 700)); // be polite to free APIs
      const label = "name" in s ? s.name : "tag" in s ? `dev.to/${s.tag}` : "actor" in s ? s.actor : s.kind;
      try {
        const fresh = (await fetchSource(s)).filter(
          (i) => i.title.length > 12 && /^https:\/\//.test(i.url) && Date.now() - Date.parse(i.published) < 4 * 864e5 && !BLOCKED.test(`${i.title} ${i.summary}`),
        );
        if (!fresh.length) continue;
        const rows = fresh.map((i) => ({
          candidate_type: "news",
          origin: "NEWS",
          title: i.title.slice(0, 300),
          summary: withoutTitle(i.title, i.summary),
          source: i.source,
          imageurl: i.image,
          importance: Math.min(1, i.score + (i.image ? 0.15 : 0)),
          topics: s.topics,
          metadata_json: { source_url: i.url, source_name: i.source },
          published_at: new Date(i.published).toISOString(),
          expires_at: new Date(Date.now() + 3 * 864e5).toISOString(),
        }));
        const unique = [...new Map(rows.map((r) => [r.title, r])).values()];
        const { data, error } = await supabaseAdmin!.from("feed_candidates").upsert(unique, { onConflict: "title", ignoreDuplicates: true }).select("id");
        if (error) throw new Error(error.message);
        if (data?.length) await supabaseAdmin!.from("content_metrics").insert(data.map((d) => ({ feed_candidate_id: d.id })));
        added += data?.length ?? 0;
      } catch (e: any) {
        failed.push(`${label}: ${e.message}`);
      }
    }
    // Keep the pool small: anything expired and never used is of no further value.
    await supabaseAdmin!.from("feed_candidates").delete().lt("expires_at", new Date(Date.now() - 7 * 864e5).toISOString()).eq("origin", "NEWS");
    console.log(`[bots] feeds read: ${added} new, ${failed.length} failed${failed.length ? ` (${failed.join("; ")})` : ""}`);
    return { added, failed };
  } finally {
    running = false;
  }
}

/** Copies a remote picture into our Cloudinary so it keeps working if the original disappears. */
export async function mirrorImage(url: string | null): Promise<string | null> {
  const { CLOUDINARY_CLOUD_NAME: cloud, CLOUDINARY_UPLOAD_PRESET: preset } = process.env;
  if (!url || !cloud || !preset) return url;
  try {
    const form = new FormData();
    form.append("file", url);
    form.append("upload_preset", preset);
    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(15_000) });
    return ((await res.json()) as any).secure_url || null;
  } catch {
    return null;
  }
}
