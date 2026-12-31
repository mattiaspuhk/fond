# Fond

I save a lot of Instagram posts and never look at them again. Restaurants, recipes, the odd lamp. Fond is an iPhone app that reads those saves and files them, so that "that seafood place in Lisbon" is a card with a name, a neighbourhood and a map link.

You share an Instagram collection with Fond's account and keep saving posts the way you already do. About a minute later the post is on your board, sorted into food places, recipes, outfits, travel spots, home & tech, or other.

<p>
  <img src=".github/images/board.png" width="32%" alt="The board, with cards for saved food places such as Cervejaria Ramiro in Lisbon">
  <img src=".github/images/guess.png" width="32%" alt="A saved place titled Probably Pena Palace, with the question: Is this the place?">
  <img src=".github/images/search.png" width="32%" alt="Search results for Copenhagen, with cafés, a museum and an outfit">
</p>

<sub>The saves in these pictures are made up. The places are real.</sub>

## Where it stands

Fond is a prototype. It runs on a Mac with the app in the iPhone simulator, and there's nothing to sign up for yet. TikTok doesn't work yet either. Web pages do: paste a link and Fond reads it.

## It tells you when it's guessing

Creators often leave out the useful part. The caption says "this view!!" and nothing else, and a language model will happily name a palace anyway.

So Claude has to quote the words that name a place or an amount, and [ordinary code](server/src/pipeline/evidence.ts) checks that the quote is really in the post. If it isn't, the claim is marked as Fond's guess. The app then says "Probably Pena Palace" and asks you if that's right. Recipes work the same way: each amount says whether it came from the creator, a website or Fond.

The check compares words, not meaning, so it can still be fooled. It does catch names that nobody said.

## What it won't do

Fond doesn't scrape. It never opens Instagram or TikTok pages, and works with what Instagram's official webhooks send. You can also import the list of saved posts from your Instagram export, but those stay plain links. [One file](server/src/lib/fetchPolicy.ts) decides which addresses the server may request.

That has a price. A shared collection passes on the video, but not the link or who posted it. Fond can read the video, which means stills, on-screen text and speech, but only for accounts you list by hand. Speech recognition runs on the server itself, and the video is deleted afterwards.

## Ask your own agent

Fond has an MCP server, so Claude or another agent can use your saves. Try "Plan a day in Lisbon from what I saved, grouped by area", or ask for a shopping list from three recipes. Agents can read your saves and can't change them. The command to connect one is in the app, under Settings.

## Run it

You need a Mac with Xcode 27 and an iOS simulator, Docker, Node 24, pnpm, and a [Claude API key](https://platform.claude.com/settings/keys).

```sh
git clone https://github.com/mattiaspuhk/fond.git
cd fond/server
pnpm install
cp .env.example .env    # then fill in ANTHROPIC_API_KEY
pnpm prototype
```

That starts Postgres, the server and the worker, and adds 28 made-up saves. Reading them costs about 2 US cents. Fond stops reading at $2 a day unless you change `FOND_DAILY_LIMIT_USD`.

Leave it running and open the app from a second terminal, also in `server/`:

```sh
pnpm prototype:app
```

The first build takes a few minutes. When the app opens, tap "Use Fond on this Mac".

Connecting a real Instagram account takes a Meta app and a server with a public address. [`.env.example`](server/.env.example) explains every setting.

## Finding your way around

The server is TypeScript with Hono, Drizzle and Postgres. A webhook is stored first and read later by a separate worker, through a pg-boss queue. The app is SwiftUI, and its API client is generated from the server's OpenAPI file.

| Folder | What's in it |
|---|---|
| `server/src/pipeline` | From a caption, video or web page to a category, places and a recipe |
| `server/src/video` | Stills and speech from a video |
| `server/src/jobs` | The worker's jobs, and the spending limits |
| `server/src/agents` | The MCP tools |
| `server/evals` | Made-up posts with known answers, to score a prompt change |
| `ios/FondKit` | The app: logic in `FondKit`, screens in `FondUI` |

Tests need neither Docker nor an API key:

```sh
(cd server && pnpm test)
(cd ios/FondKit && swift test)
```

`pnpm eval:places` and `pnpm eval:recipes` score the prompts with real Claude calls, for a few cents a run.
