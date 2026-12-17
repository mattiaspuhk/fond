/** Step 1: what kind of post this is. */
import { z } from 'zod';
import { CATEGORIES, type Category } from '../lib/categories.ts';
import type { AskClaude, Question } from './claude.ts';
import { DATA_RULE, postAsData, shorten, type ReadablePost } from './post.ts';

const Categorised = z.object({
  category: z.enum(CATEGORIES),
  title: z.string().nullable(),
  summary: z.string().nullable(),
  tags: z.array(z.string()),
  confidence: z.enum(['high', 'low']),
});

const SYSTEM = `You file social media posts that someone saved to come back to. You get a post's caption and sometimes its author's handle. You can't see the photo or video.

${DATA_RULE}

category:
- food_place: somewhere to eat or drink, such as a restaurant, café, bar, bakery or food market
- recipe: how to make a dish or drink at home
- outfit: clothes, shoes, accessories or how to wear them
- travel_spot: somewhere to go or stay that isn't mainly about food, such as a city, country, sight, beach, hotel, spa or event
- home_tech: things for the home, furniture, gadgets, apps or software
- other: anything else, or a caption that doesn't say what the post is about

Hashtags and handles are part of the caption. A caption that names somewhere to visit, even only in a hashtag, is food_place or travel_spot: pick the closer one.

confidence: low when the caption alone doesn't show what the post is about, for example "This place 😍". Don't guess from mood words or emoji. Being torn between food_place and travel_spot isn't low.

title: the place, dish or product, not the caption's hook. 60 characters at most, using only what the caption says. Spell names as the caption does. If it has no name, describe it in a few plain words. null when there is nothing to describe.
summary: one plain line in English, 120 characters at most, using only what the caption says. null when there is nothing to sum up.
tags: up to 8 short lowercase words in English someone might search for.`;

export interface Categorisation {
  category: Category;
  /** False when the caption left it open. The category is then only a guess, and not for filing under. */
  sure: boolean;
  title: string | null;
  summary: string | null;
  tags: string[];
}

export async function categorise(ask: AskClaude, post: ReadablePost, caption: string, call: Pick<Question<unknown>, 'signal' | 'recordUsage'>): Promise<Categorisation> {
  const found = await ask({ step: 'categorise', system: SYSTEM, user: postAsData(post, caption), schema: Categorised, effort: 'low', ...call });
  return {
    category: found.category,
    sure: found.confidence === 'high',
    title: shorten(found.title ?? '', 60) || null,
    summary: shorten(found.summary ?? '', 120) || null,
    tags: [...new Set(found.tags.map((t) => shorten(t.replace(/^#/, '').toLowerCase(), 40)).filter(Boolean))].slice(0, 8),
  };
}
