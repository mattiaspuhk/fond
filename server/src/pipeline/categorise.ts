/** Step 1: what kind of post this is. */
import { z } from 'zod';
import { CATEGORIES, type Category } from '../lib/categories.ts';
import type { AskClaude, Question } from './claude.ts';
import { DATA_RULE, postAsData, shorten, VIDEO_DATA_RULE, WEB_NOTE, type Material } from './post.ts';

const Categorised = z.object({
  category: z.enum(CATEGORIES),
  title: z.string().nullable(),
  summary: z.string().nullable(),
  tags: z.array(z.string()),
  confidence: z.enum(['high', 'low']),
});

const CATEGORY = `category:
- food_place: somewhere to eat or drink, such as a restaurant, café, bar, bakery or food market
- recipe: how to make a dish or drink at home
- outfit: clothes, shoes, accessories or how to wear them
- travel_spot: somewhere to go or stay that isn't mainly about food, such as a city, country, sight, beach, hotel, spa or event
- home_tech: things for the home, furniture, gadgets, apps or software`;
const TAGS = `tags: up to 8 short lowercase words in English someone might search for.`;

const FROM_CAPTION = `You file social media posts that someone saved to come back to. You get a post's caption and sometimes its author's handle. You can't see the photo or video.

${DATA_RULE}

${CATEGORY}
- other: anything else, or a caption that doesn't say what the post is about

Hashtags and handles are part of the caption. A caption that names somewhere to visit, even only in a hashtag, is food_place or travel_spot: pick the closer one.

confidence: low when the caption alone doesn't show what the post is about, for example "This place 😍". Don't guess from mood words or emoji. Being torn between food_place and travel_spot isn't low.

title: the place, dish or product, not the caption's hook. 60 characters at most, using only what the caption says. Spell names as the caption does. If it gives no name, describe it in a few plain words, such as "Striped lighthouse near Porto". Never name what you only recognise from the description. null when there is nothing to describe.
summary: one plain line in English, 120 characters at most, using only what the caption says. null when there is nothing to sum up.
${TAGS}`;

const FROM_VIDEO = `You file social media posts that someone saved to come back to. You get stills from the post's video in order, with the words shown on screen and spoken in it, and sometimes its caption and its author's handle. Speech was written down by a computer, which can mishear names.

${VIDEO_DATA_RULE}

${CATEGORY}
- other: anything else, or a video that doesn't show what the post is about

A video of cooking at home is a recipe. A video of eating out, or of food at a restaurant, stall or market, is a food_place.

confidence: low when you can't tell what kind of post it is. Not knowing the name of the place, dish or event doesn't make it low, and being torn between food_place and travel_spot doesn't either.

title: the place, dish or product, not the video's hook. 60 characters at most. Only use a name that the caption, the on-screen words or the speech give, spelled as they spell it, and never one from song lyrics. If they give none, describe what is shown in a few plain words, such as "Beach with striped umbrellas". Never name what you only recognise from the picture. null when there is nothing to describe.
summary: one plain line in English, 120 characters at most. The same goes for names. null when there is nothing to sum up.
${TAGS}`;

/** Enough to see what a video is about. */
const STILLS = 10;

export interface Categorisation {
  category: Category;
  /** False when the post left it open. The category is then only a guess, and not for filing under. */
  sure: boolean;
  title: string | null;
  summary: string | null;
  tags: string[];
}

export async function categorise(ask: AskClaude, post: Material, call: Pick<Question<unknown>, 'signal' | 'mayPay' | 'recordUsage'>): Promise<Categorisation> {
  const system = (post.stills.length ? FROM_VIDEO : FROM_CAPTION) + (post.platform === 'web' ? WEB_NOTE : '');
  const found = await ask({ step: 'categorise', system, user: postAsData(post, STILLS), schema: Categorised, effort: 'low', ...call });
  return {
    category: found.category,
    sure: found.confidence === 'high',
    title: shorten(found.title ?? '', 60) || null,
    summary: shorten(found.summary ?? '', 120) || null,
    tags: [...new Set(found.tags.map((t) => shorten(t.replace(/^#/, '').toLowerCase(), 40)).filter(Boolean))].slice(0, 8),
  };
}
