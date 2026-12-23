/**
 * Where personas get things to share. Every source here is a public feed or an open API made for reading,
 * so no login, no browser and almost no memory is needed. Edit freely; "topics" decides which personas pick it up.
 */
export type FeedSource =
  | { kind: "rss"; name: string; url: string; topics: string[] }
  | { kind: "devto"; tag: string; topics: string[] }
  | { kind: "hackernews"; topics: string[] }
  | { kind: "mastodon"; server: string; topics: string[] }
  | { kind: "bluesky"; actor: string; topics: string[] };

export const FEED_SOURCES: FeedSource[] = [
  { kind: "hackernews", topics: ["technology", "programming", "startups"] },
  { kind: "mastodon", server: "mastodon.social", topics: ["general"] },
  { kind: "bluesky", actor: "nature.com", topics: ["science"] },
  { kind: "bluesky", actor: "npr.org", topics: ["general"] },
  { kind: "devto", tag: "ai", topics: ["ai", "programming"] },
  { kind: "devto", tag: "webdev", topics: ["frontend", "programming"] },
  { kind: "devto", tag: "design", topics: ["design", "ux"] },
  { kind: "rss", name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index", topics: ["technology"] },
  { kind: "rss", name: "WIRED", url: "https://www.wired.com/feed/rss", topics: ["technology", "science"] },
  { kind: "rss", name: "TechCrunch", url: "https://techcrunch.com/feed/", topics: ["startups", "business"] },
  { kind: "rss", name: "Smashing Magazine", url: "https://www.smashingmagazine.com/feed/", topics: ["design", "frontend"] },
  { kind: "rss", name: "UX Collective", url: "https://uxdesign.cc/feed", topics: ["design", "ux"] },
  { kind: "rss", name: "HubSpot", url: "https://blog.hubspot.com/marketing/rss.xml", topics: ["marketing"] },
  { kind: "rss", name: "Entrepreneur", url: "https://www.entrepreneur.com/latest.rss", topics: ["business", "entrepreneurship"] },
  { kind: "rss", name: "GameSpot", url: "https://www.gamespot.com/feeds/mashup/", topics: ["gaming"] },
];
