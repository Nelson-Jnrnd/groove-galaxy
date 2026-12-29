# Groove Galaxy

An explorable map of the artists in a Spotify listening history. One bubble
per artist, sized by how much they have actually been played, positioned so
that artists people play together end up near each other. Pan, zoom, search,
click a bubble to see why it sits where it does.

The history comes from the file Spotify gives anyone who asks for their own
data. It is **read in the browser and stays there**: there is no server, no
account and no key. Without a file, the page shows an invented listener, and
**Explore by genre or artist** starts from a genre or an artist instead of
from anybody's listening ([`docs/discover-spec.md`](./docs/discover-spec.md)).

It answers a different question than the `/music` page on
[nelson-j.ch](https://nelson-j.ch): that one says *what is playing right
now*, this one says *what does the whole shape of my listening look like*.

Two controls decide *which* listening it draws:

- a **period selector** (`7D · 1M · 3M · 6M · 1Y · ALL`) rebuilds the map
  from the last week, month, … or year of the history, so "what have I actually been
  playing this month" is one click from "what have I ever played";
- **Explore over time** cuts the same history into calendar years or months,
  so the galaxy can be watched filling, emptying and refilling.

The product requirements live in [`SPEC.md`](./SPEC.md), and the temporal
ones in [`docs/temporal-spec.md`](./docs/temporal-spec.md). Both were
written when the listening came from Last.fm. This README covers
what was actually built and, in §"Decisions", what each of the spec's open
questions was resolved to.

## Stack

- **[Astro](https://astro.build/)** (static output) + **TypeScript**, plain
  CSS with design tokens — the same stack as the personal site, with a look
  of its own: a printed poster, in flat vivid colours and black.
- The map itself is a single **canvas 2D** surface (`src/scripts/map.ts`).
  No charting or graph library: at three hundred bubbles the whole frame is a
  few hundred arcs, and drawing it by hand keeps the bundle small
  and the pan/zoom exactly as responsive as it needs to be.
- No runtime backend and no build-time data step: the deployed site is an
  HTML file, a stylesheet, about 45 kB of JavaScript (gzipped) and the
  example.

## Project structure

```
src/
├── lib/
│   ├── spotify.ts         # reading the history file, in both its formats
│   ├── zip.ts             # just enough ZIP to open the archive it comes in
│   ├── library.ts         # a history as columns, what a period covers, storage
│   ├── example.ts         # the invented listener
│   ├── artists.ts         # ListenBrainz and MusicBrainz: pooled, batched, cached
│   ├── genres.ts          # genres and their artists, and finding one by name
│   ├── shelf.ts           # similar artists that ship with the page
│   ├── sky.ts             # families of styles: their genres and their colours
│   ├── look.ts            # the colours and typefaces the map is painted with
│   ├── names.ts           # when two spellings are the same artist
│   ├── cache.ts           # IndexedDB store, one lifetime per kind of entry
│   ├── layout.ts          # MDS seed, force simulation (steppable), clustering
│   ├── period.ts          # the rolling windows: labels, play floors, captions
│   ├── viewstate.ts       # what the URL means (library · period · year)
│   ├── history.ts         # play dates → calendar frames
│   ├── temporal.ts        # temporal universe, per-year state, derived facts
│   ├── explore.ts         # galaxy vs frontier, systems and trails
│   ├── labels.ts          # which names fit on the canvas without colliding
│   └── build.ts           # orchestrates a live build, emitting as it goes
├── layouts/BaseLayout.astro
├── components/SiteHeader.astro
├── pages/index.astro      # the page: canvas, controls, panels, method note
├── scripts/
│   ├── map.ts             # rendering, interaction, and which view is on screen
│   ├── timeline.ts        # the temporal controller (loaded only on demand)
│   ├── explorer.ts        # System View: travelling outward (also on demand)
│   ├── focus.ts           # the page of one artist, in slices of colour
│   ├── start.ts           # the genres to start exploring from (also on demand)
│   ├── importer.ts        # the dialog a history comes in and goes out by
│   ├── finder.ts          # the search box both of them use
│   └── panel.ts           # rewriting a panel without losing the reader's place
└── styles/                # global.css, and focus.css for the page of one artist

scripts/build-example.ts   # makes public/example.json
scripts/build-genres.ts    # makes public/genres.json and genres-more.json
scripts/build-similar.ts   # makes public/similar/, after the genres
test/                      # node --test, no browser: the arithmetic and the URLs
```

The split is the point: data (`spotify`, `library`, `artists`) → temporal model
(`history`, `temporal`) → graph and layout (`build`, `layout`) → rendering and UI
(`scripts/`). Nothing under `lib/` touches a canvas, which is what lets the
year-by-year arithmetic be tested without one.

## Run locally

```bash
npm install
npm run dev              # http://localhost:4321/groove-galaxy
npm run build            # static output to ./dist
npm run preview
npm run check            # astro type/diagnostics check
npm test                 # node --test (Node 22+, no browser needed)
```

## The history file

Spotify sends it on request: [privacy page](https://www.spotify.com/account/privacy/),
"Download your data", "Extended streaming history", then confirm by email. It
takes up to 30 days. The page takes the .zip as it is, or the .json files in
it. The smaller "Account data" export, which has the last year, works too.

- A play counts from thirty seconds on. Podcasts, audiobooks and videos don't.
- The same file given twice counts once. Where both formats cover the same
  time, the extended one is believed.
- Only artists, titles and dates are kept, in an IndexedDB of their own. The
  rest of the file (IP addresses, devices) is dropped on reading.
- A new file replaces the old one. If it has fewer plays, the page asks.
- "Delete it" removes the history and everything looked up for it.

What leaves the browser: names of the most played artists with up to five of
their songs, to ListenBrainz; requests for their covers, to the Cover Art
Archive; and what is typed in the search box, to MusicBrainz.

There is no Spotify login because Spotify limits apps without a registered
business to a handful of users, and doesn't share play counts. Apple Music
could be added the same way, from its own export, once there is a real file
to build it against.

### The example

`public/example.json` is an invented listener: 167 real artists, and how often
each was played from 2019 to 2026. It ships with their similarity, genres and
covers, so the first visit needs no lookups. To remake it:

```bash
node --experimental-strip-types scripts/build-example.ts
```

## How a map gets built

1. **The artist set** is counted from the history. Every bubble exists at
   once, correctly sized, arranged on an even spiral.
2. **Who they are.** ListenBrainz knows artists by id. A name alone isn't
   enough (there are a dozen Nirvanas), so each artist is recognised by up to
   five of the listener's own songs, a hundred per request. The artist most of
   the songs agree on wins, because any one of them can lead to a cover band.
3. **Similarity** is one request per artist, eight at a time: the artists that
   ListenBrainz users play in the same sittings, as a share of the closest
   one. Asking for several artists at once looks cheaper, but the service then
   lists each neighbour under only one of them. The strength of a tie is the
   average of how both artists see it.

   Real histories hold many artists ListenBrainz can't say anything about: a
   fifth of the map in one, two thirds in another. Those are tied, more
   weakly, to the artists the listener plays them next to, and their panel
   says so.
4. **Groups** come from Louvain community detection over the finished graph,
   which is what colours the bubbles.
5. **Genres and covers** follow in the background, fifty artists per request.
   Groups are named after their heaviest artist until then.

Measured with 300 artists and nothing cached: bubbles in half a second,
complete in about 30 seconds. On the next visit, about one second. Covers are
only fetched for bubbles big enough on screen to show one.

## Periods, and years

Two different questions, deliberately kept apart (§33 of the temporal spec):
*what am I listening to now* is a rolling window, *how did this become what
it is* is a calendar. "12 months" and "2025" are not two options of the same
kind, so they do not sit in one selector.

### The rolling period

`?period=` takes `7day`, `1month`, `3month`, `6month`, `12month` or `overall`,
and anything else means `overall`. Changing it rebuilds the map in place.

Periods count back from the last play in the file, not from today. A file
takes weeks to arrive and is then kept for months, so "the last 7 days" would
otherwise be empty.

Bubble size is always plays **inside the chosen window**. The play floor moves
with it (2 plays over a week, 25 over a lifetime), and comes down for a light
listener until a hundred artists are on the map.

### The timeline

Every play has its own date, so a year is exactly what was played in it. Dates
are UTC, which is how Spotify writes them.

One thing is built and never rebuilt:

- **one artist universe** — every year's top 50, unioned, topped up by total
  plays, capped at 300. A one-year obsession gets in on the strength of that
  year; a decade of steady background listening gets in on volume.
- **one similarity graph, one clustering, one layout.** Positions and group
  colours are computed once for the whole timeline and then held still.

A year then changes exactly two numbers per artist: radius and opacity. An
artist who stops being played shrinks and fades; when they come back, they
come back to the same place, which is the whole reason the map is worth
having a memory of. Bubbles that would overlap at their new sizes get a
bounded nudge — never more than ~24 units from where the reference layout put
them — rather than a fresh force simulation, because "the electronic corner
grew" is a fact about listening and "everything moved" is not.

The timeline runs from the first play to the last. Quiet years in between
stay, because a quiet year is a real thing to see.

**Months.** The *Years / Months* switch opens the same history month by month
(`?view=timeline&month=2024-08`).

## When a lookup fails

Every request has twenty seconds. Failures are tried five times with growing
pauses, three times when somebody is watching, and being throttled is waited
out. After 32 failures in a row the service counts as down and the rest give
up at once. The map is still drawn, says how many artists couldn't be looked
up, and offers to try again.

A failure is never stored as an empty answer. Real empty answers (an artist
without genres or covers) are kept for a day.

## Saving

**save** writes the current view to a PNG, with the period
underneath. Covers are requested again with CORS for it, since a canvas with
other sites' images on it can't be read; any that are refused are drawn as
plain bubbles.

## The cache

The observation it is built on: **similarity is not personal.** That Daft
Punk is close to Justice is true of everybody's map. `src/lib/cache.ts` files
what was looked up by kind (who a name is, similarity, genres, covers,
listener counts), for 30 days each, in IndexedDB. Past a ceiling, covers go
first and similarity last. Every failure path (private browsing, disabled
storage) lands on "cache miss" and nothing worse.

## Decisions

The spec deliberately left the following open. Here is what they were
resolved to, and why.

A fuller comparison of Last.fm against Spotify, ListenBrainz and Deezer —
including a measured bake-off on this map's own artists — is in
[`docs/data-providers.md`](./docs/data-providers.md). It was written before Last.fm
started refusing keys without a Pro subscription in December 2026.

**OQ-1 — Similarity signal and layout.** Similarity is
ListenBrainz's session-based score, which is derived from listening behaviour
rather than editorial genre tags — exactly the kind of signal REQ-8 asks for.
Layout is MDS-seeded force-directed placement. MDS alone gives good global
structure but piles bubbles on top of each other; a force pass alone is at
the mercy of its starting positions. Together they are stable, deterministic
(fixed seed → identical map for identical input) and cheap enough to run in
a few seconds at build time.

**OQ-2 — Rendering and stack.** Astro + canvas 2D, deployed to GitHub Pages
as a project site. Canvas over SVG because three hundred bubbles with artwork
would be three hundred live DOM nodes to hit-test and repaint; canvas over
WebGL because at this size WebGL buys nothing and costs a dependency.

**OQ-3 — Inclusion rule.** Top 300 artists, minimum 25 plays all-time. The
cap keeps the map explorable and the build to seconds; the
floor drops the one-play tail, which has no similarity structure to place it
by anyway. Stated verbatim under the map, and again in the method note
(REQ-3).

**OQ-4 — Cluster labels.** Groups are labelled, but nothing is labelled *by
hand*. Each group's name is whichever MusicBrainz genre (or country) is most distinctive to its
members — common inside the group and comparatively rare outside it, so the
groups don't all come out called "electronic". A group whose members share no
tags at all is named after its most-played artist. The names are written across
the map, and give way once you zoom in to the artists. The legend says plainly
that this describes what landed there rather than what anything was sorted
by.

**OQ-5 — Link from `/music`.** A plain outbound link, not an iframe. The map
wants the whole viewport and its own pan/zoom gestures, both of which an
iframe inside a document-style page fights with. Groove Galaxy carries the
site's header and links back to `/music` and the homepage from every state
(REQ-28/29), and those links target `_top` so it behaves correctly if it is
ever embedded after all. **This side is ready; the link on `/music` itself
still needs adding in the personal site repo** — see "Still to do".

**OQ-6 — Snapshot mechanics.** *Superseded.* There is no snapshot. The map
is built in the browser on every visit and what it needs is cached there, which is what
made the weekly job, the committed dataset and the "as of" staleness notice
all unnecessary — and retires SPEC NG2, REQ-25 and REQ-32 with them.

**OQ-7 — Bubble scale.** Logarithmic, radius from ~11 to ~58 layout units.
Play counts run from thousands down to 25, so a linear scale
would render most of the map as invisible dust. Monotonic in plays either way
(REQ-5).

**OQ-8 — Colour.** Colour encodes the derived group and nothing else, in a
muted palette assigned by group size. Because the groups fall out of the
similarity graph rather than out of a genre list, colour cannot smuggle in a
category that wasn't derived from the data — and it carries no axis meaning,
since it isn't a function of position.

## Beyond the map

The map is the territory the listener has actually played. The
similarity data reaches further than that, and exploration is the part that
crosses the border — without ever pretending the far side is part of the
map (`docs/exploration-spec.md`).

Two ways in, answering two different questions:

- **A region.** Picking a group, by its name on the map or in the legend, frames that part of the map and
  dims the rest — the same coordinates, zoomed into, never a second layout.
  Every member's similarity list is then folded together and everything
  already on the map is removed from it, leaving the artists the region
  points at from the outside. They are ranked by how many members of the
  region reach them before how strongly any one of them does, so what
  surfaces is "just beyond *this* region" rather than "one artist's
  obsession", and each is placed out past the rim in the direction of the
  members responsible for it.
- **An artist.** "Explore from here" in any artist's panel opens their own
  system: they sit at the centre, and everything around them is placed by
  similarity *to them* — closer means more alike. Size means nothing there,
  deliberately: on the map it means plays, and an artist beyond the map has
  none to show.

Choosing any artist re-centres on them and asks about exactly that
one artist, so a hop outward costs one similarity lookup and the whole thing
can go on indefinitely without downloading a graph. Opening a region, or a
system for an artist already on the map, usually costs nothing at all — the
build asked those questions already and the cache still has the answers.

Two things it refuses to say. It never colours an outside artist with a
group's colour: those groups are an outcome of clustering the *map*, and
this artist was not in it. And it never shows "0 plays" — "beyond your
Galaxy" means "not in the artist set this map is showing", which depends on
the period you picked, and is not evidence that anybody has never listened
to them. The frontier's visual language is a neutral fill and a dashed rim
rather than another hue, so the distinction survives greyscale.

The search box in the bar goes to any artist: the ones on screen and in the
Galaxy first, then whatever MusicBrainz finds by that name, best known first. The map's own search
offers those too, as artists beyond the map.

The bar along the top is the answer to *how do I get back*: it says where
you are, Back retraces every hop, browser Back does too, and "Return to Galaxy" restores the map — still built, still framed
on whatever region the exploration started from. `?explore=<artist>` carries
the current system in the URL; the trail itself lives in session history,
and artist names rather than cluster ids are the anchors, because a name
still means the same artist after the map is rebuilt.

## On axes

There is deliberately no axis legend, and no claim anywhere in the UI that
left/right or up/down means anything. They don't: the layout is
rotation-arbitrary, and only the distance between two bubbles carries
information. What *is* offered instead is per-artist explainability — open
any bubble and it lists the artists it was pulled toward and how strong each
link is, which is the honest version of "why is this here".

## Accessibility

Every bubble also exists as a real button in a screen-reader-only list:
focusing one pans the map to it and outlines it, activating one opens the
same detail panel a click would, and focus moves into the panel and back out
again on close. The list sits *after* the search box and controls in the tab
order, since searching by name is the faster route through three hundred
artists. Colour is never the only carrier of meaning — every group's name is
written out on the map, in the legend and in each artist's panel.

The period buttons and the timeline controls are ordinary buttons with a real
pressed state; arrow keys move along the period row the way a segmented
control should, and rebuilding the map never takes focus away from the button
that asked for it. One polite live region carries the coarse news — "3 months
ready. 39 artists.", "2024 selected. 27 active artists." — while the caption
strip carries the per-artist progress silently: a map settling three hundred
bubbles, or a timeline playing through eight years, must not become three
hundred announcements. In the timeline, only artists actually played in the
selected year are offered in the keyboard list; the rest are gone from it, as
they are from the canvas.

Exploration is keyboard-first for the same reason: legend entries are real
buttons that frame a region on Enter, and every node that is drawn is also a
row in a panel — the frontier around a region, and the artists around a
system — so travelling never requires hitting a circle with a pointer. Status
is never carried by colour alone: known territory has a solid rim, anything
beyond the map a dashed one, somewhere already visited a second ring, and
each row says "in your Galaxy", "beyond" or "explored" in words. Each new
system announces itself once — "Exploring Justice. 6 related artists are in
your Galaxy and 10 are beyond it." — and the recentring animation is skipped
entirely when reduced motion is asked for.

## Still to do

- **Exploring a year.** Exploration runs from rolling-period maps only. The
  timeline holds its artist universe and its geography still on purpose, so
  "the artists around my 2018 galaxy" is a different question and deserves
  its own design (exploration spec §19).

- **Add the link on the personal site.** `/music` needs a link out to this
  map (REQ-27). It lives in a different repository
  (`nelson-jnrnd/nelson-jnrnd.github.io`, `src/pages/music.astro`) so it
  isn't part of this change. Something like:

  ```html
  <p class="music__more">
    <a href="https://nelson-jnrnd.github.io/groove-galaxy/">
      Explore the whole listening map →
    </a>
  </p>
  ```

- **Turn Pages on.** Repository → Settings → Pages → *Build and deployment →
  Source* must be **GitHub Actions**. The deployed URL
  (`https://nelson-jnrnd.github.io/groove-galaxy/`) is what `site` + `base`
  in `astro.config.mjs` assume; change both together if it ever moves to a
  custom domain.
