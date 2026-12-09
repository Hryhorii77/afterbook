import type { MetadataRoute } from 'next';
import { STOCKS } from '@/lib/stocks/tokens';
import { siteUrl } from '@/lib/share/siteUrl';
import { TERMS_UPDATED } from '@/lib/legal/terms';

// The pages people land on: home, Markets (the tape), More, the biggest-gap page, every tokenized stock (/stocks), memestocks (/memes), Borrow, the basket builder, Baskets and its risks page, the terms, the two pages for agents (/AGENTS.md, /llms.txt), and one page
// per tracked stock (so it follows lib/stocks/tokens.ts by itself). All of it is live data.
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: `${siteUrl}/`, lastModified: now, changeFrequency: 'hourly', priority: 1 },
    { url: `${siteUrl}/markets`, lastModified: now, changeFrequency: 'hourly', priority: 0.9 },
    { url: `${siteUrl}/more`, lastModified: now, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${siteUrl}/today`, lastModified: now, changeFrequency: 'hourly', priority: 0.9 },
    { url: `${siteUrl}/stocks`, lastModified: now, changeFrequency: 'daily', priority: 0.7 },
    { url: `${siteUrl}/memes`, lastModified: now, changeFrequency: 'hourly', priority: 0.6 },
    { url: `${siteUrl}/plan`, lastModified: now, changeFrequency: 'weekly', priority: 0.6 },
    { url: `${siteUrl}/traction`, lastModified: now, changeFrequency: 'daily', priority: 0.4 },
    { url: `${siteUrl}/agents`, lastModified: now, changeFrequency: 'weekly', priority: 0.5 },
    { url: `${siteUrl}/rules`, lastModified: now, changeFrequency: 'weekly', priority: 0.6 },
    { url: `${siteUrl}/borrow`, lastModified: now, changeFrequency: 'hourly', priority: 0.8 },
    { url: `${siteUrl}/build`, lastModified: now, changeFrequency: 'hourly', priority: 0.7 },
    { url: `${siteUrl}/baskets`, lastModified: now, changeFrequency: 'weekly', priority: 0.6 },
    { url: `${siteUrl}/terms`, lastModified: new Date(TERMS_UPDATED), changeFrequency: 'monthly', priority: 0.3 },
    { url: `${siteUrl}/baskets/risks`, lastModified: now, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${siteUrl}/AGENTS.md`, lastModified: now, changeFrequency: 'weekly', priority: 0.2 },
    { url: `${siteUrl}/llms.txt`, lastModified: now, changeFrequency: 'weekly', priority: 0.2 },
    ...STOCKS.map((s) => ({ url: `${siteUrl}/${s.symbol}`, lastModified: now, changeFrequency: 'hourly' as const, priority: 0.7 })),
  ];
}
