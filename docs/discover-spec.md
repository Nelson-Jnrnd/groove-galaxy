# Exploring from a genre or an artist

For a visitor who has no history to import: no account, no file, no listener.
`?view=explore` asks where to start, and everything after that is System View
(`exploration-spec.md`) with no Galaxy underneath.

## The rule

Artists lead to artists, the styles in the foot of the page lead to those
genres, and a genre leads back to its artists, so it is one graph to walk
around in. The page itself is the one in `exploration-spec.md`, "The page as
built".

This differs from System View over a listener's map in two ways:

| | Over a map | Here |
|---|---|---|
| A style in the foot | says what they play | opens that genre |
| The mark on a cover | "+" for new to you | none |

## A genre in the middle

- Sixteen artists, twelve on a phone: three in five are the best known, and the
  others are the ones the genre fits best.
- Distance is an order, truest to the genre first. How far people agree is
  often a tie, so it isn't shown as a percentage.
- An artist is in the slice of their leading style *besides* this genre, or of
  the next one when most of the artists share that.
- Sizes run from the least to the best known of the artists on screen.
- The artist somebody came from stays on screen if they are among its artists.

## What ships with the page

ListenBrainz and MusicBrainz can take many seconds or refuse, and a first
visitor's second click is a bad moment for that. So these are files:

| File | What | Loaded |
|---|---|---|
| `public/genres.json` | 53 genres with 30 artists each, and every genre's name | with this mode |
| `public/genres-more.json` | 300 narrower genres with 18 artists each | with the first of those |
| `public/similar/*.json` | who is close to those artists, with their styles and listeners | one small file per hop |

Everything else is looked up live. To make them again, in this order:

```bash
node --experimental-strip-types scripts/build-genres.ts
node --experimental-strip-types scripts/build-similar.ts
```

`genres.json` and `genres-more.json` carry the same stamp and only work as a
pair. If a browser holds an old one, the genre is looked up live instead.

They share what they know about artists (`scripts/people.ts`) and how they ask
for it (`scripts/ask.ts`), so all three sets of files have to be made together.

## When something isn't there

- A genre or an artist nobody knows leads to the start screen, which says so.
- A hop that fails leaves the visitor where they were, with "Try again".
- If the first place of all fails, choosing another one takes its place, so
  Back never leads into it.
- A search that finds nothing offers names spelled much like it, and Enter
  takes the first of them.
- Names in another script are shown in Latin letters where MusicBrainz has
  them.

## Addresses

`?view=explore`, `&genre=trip+hop`, `&artist=Portishead&id=…`. The id says
which namesake is meant and saves the search by name. Each hop is an entry in
the browser's history, and the way there is kept with it, so Back, Forward and
a reload bring back the route.

## Left out on purpose

- Saving favourites. It needs storage, a list and a way to export it. The
  route and shareable addresses do for now.
- Lesser-known namesakes in the search. The best-known one is offered.
- Comparing with an imported history, except for its play count.
