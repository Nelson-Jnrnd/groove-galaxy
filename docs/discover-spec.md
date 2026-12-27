# Exploring from a genre or an artist

For a visitor who has no history to import: no account, no file, no listener.
`?view=explore` asks where to start, and everything after that is System View
(`exploration-spec.md`) with no Galaxy underneath.

## The rule

Everything with a name on the canvas is a place, and choosing it goes there.
Artists lead to artists, a style's label leads to that genre, and a genre
leads back to its artists, so it is one graph to walk around in.

This differs from System View over a listener's map in three ways:

| | Over a map | Here |
|---|---|---|
| A style's label | focuses that style | opens that genre |
| A node's mark | played or new | visited, as a second ring |
| The panel | opens on request | starts open; on a phone its first lines stay in view |

## A genre in the middle

- Sixteen artists: the ten best known, and the six others the genre fits best.
- Distance is an order, truest to the genre first. How far people agree is
  often a tie, so it isn't shown as a percentage.
- A slice is an artist's leading style *besides* this genre.
- The artist somebody came from stays on screen if they are among its artists.

## What ships with the page

ListenBrainz and MusicBrainz can take many seconds or refuse, and a first
visitor's second click is a bad moment for that. So these are files:

| File | What | Loaded |
|---|---|---|
| `public/genres.json` | 52 genres with 30 artists each, and every genre's name | with this mode |
| `public/genres-more.json` | 300 narrower genres with 18 artists each | with the first of those |
| `public/similar/*.json` | who is close to those artists | one small file per hop |

Everything else is looked up live. To make them again, in this order:

```bash
node --experimental-strip-types scripts/build-genres.ts
node --experimental-strip-types scripts/build-similar.ts
```

`genres.json` and `genres-more.json` carry the same stamp and only work as a
pair. If a browser holds an old one, the genre is looked up live instead.

## Addresses

`?view=explore`, `&genre=trip+hop`, `&artist=Portishead&id=…`. The id says
which namesake is meant and saves the search by name. Each hop is an entry in
the browser's history, and the way there is kept with it, so Back, Forward and
a reload bring back the route and the visited marks.

## Left out on purpose

- Saving favourites. It needs storage, a list and a way to export it. The
  route and shareable addresses do for now.
- Lesser-known namesakes in the search. The best-known one is offered.
- Comparing with an imported history, except for its play count in the panel.
