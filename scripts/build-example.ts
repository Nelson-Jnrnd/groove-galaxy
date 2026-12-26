/**
 * Makes public/example.json: the invented listener a first visit shows.
 *
 *   node --experimental-strip-types scripts/build-example.ts
 *
 * Who listens to what, and in which years, is made up below. Everything about
 * the artists themselves (who sounds alike, styles, covers) is asked of
 * ListenBrainz once, here, so that the example opens without waiting for it.
 */
import { writeFileSync } from "node:fs";
import * as api from "../src/lib/artists.ts";
import type { ExampleFile } from "../src/lib/example.ts";

/** Each scene's share of the listening, 2019 to 2026, and who is in it. */
const SCENES: { years: number[]; artists: [name: string, ...tracks: string[]][] }[] = [
  // french touch
  {
    years: [9, 6, 4, 3, 3, 4, 5, 4],
    artists: [
      ["Daft Punk", "One More Time"],
      ["Justice", "D.A.N.C.E."],
      ["Air", "La femme d'argent"],
      ["Kavinsky", "Nightcall"],
      ["Cassius", "Feeling for You"],
      ["SebastiAn", "Embody"],
      ["Breakbot", "Baby I'm Yours"],
      ["Modjo", "Lady (Hear Me Tonight)"],
      ["Phoenix", "1901"],
      ["Stardust", "Music Sounds Better With You"],
      ["Mr. Oizo", "Flat Beat"],
      ["Vitalic", "Poney, Part 1"],
    ],
  },
  // electronic
  {
    years: [2, 5, 8, 10, 8, 6, 5, 6],
    artists: [
      ["Bonobo", "Kerala"],
      ["Four Tet", "Two Thousand and Seventeen"],
      ["Floating Points", "Silhouettes (I, II & III)"],
      ["Jamie xx", "Gosh"],
      ["Caribou", "Can't Do Without You"],
      ["Burial", "Archangel"],
      ["Aphex Twin", "Xtal"],
      ["Boards of Canada", "Roygbiv"],
      ["Autechre", "Bike"],
      ["Squarepusher", "Tommib"],
      ["Jon Hopkins", "Open Eye Signal"],
      ["Moderat", "A New Error"],
      ["Apparat", "Arcadia", "Goodbye", "Goodbye"],
      ["Nicolas Jaar", "Space Is Only Noise If You Can See"],
    ],
  },
  // trip hop and post-rock
  {
    years: [6, 7, 6, 4, 3, 3, 2, 2],
    artists: [
      ["Radiohead", "Weird Fishes/Arpeggi"],
      ["Thom Yorke", "Black Swan"],
      ["Portishead", "Glory Box"],
      ["Massive Attack", "Teardrop"],
      ["Tricky", "Hell Is Round the Corner"],
      ["Björk", "Hyperballad"],
      ["Sigur Rós", "Hoppípolla"],
      ["Mogwai", "Auto Rock"],
      ["Explosions in the Sky", "Your Hand in Mine"],
      ["Godspeed You! Black Emperor", "Storm"],
    ],
  },
  // psych and dream pop
  {
    years: [3, 4, 5, 6, 8, 7, 4, 3],
    artists: [
      ["Tame Impala", "The Less I Know the Better"],
      ["Pond", "Sweep Me Off My Feet"],
      ["King Gizzard & The Lizard Wizard", "Rattlesnake"],
      ["Unknown Mortal Orchestra", "So Good at Being in Trouble"],
      ["Mac DeMarco", "Chamber of Reflection"],
      ["Beach House", "Space Song"],
      ["Cocteau Twins", "Heaven or Las Vegas"],
      ["Slowdive", "When the Sun Hits"],
      ["My Bloody Valentine", "Only Shallow"],
      ["DIIV", "Doused"],
    ],
  },
  // indie rock
  {
    years: [9, 7, 4, 3, 2, 2, 2, 2],
    artists: [
      ["Arctic Monkeys", "505"],
      ["The Strokes", "Reptilia"],
      ["Interpol", "Obstacle 1"],
      ["Bloc Party", "Banquet"],
      ["Franz Ferdinand", "Take Me Out"],
      ["LCD Soundsystem", "All My Friends"],
      ["Hot Chip", "Ready for the Floor"],
    ],
  },
  // post-punk
  {
    years: [3, 3, 3, 4, 6, 5, 3, 2],
    artists: [
      ["Joy Division", "Disorder"],
      ["New Order", "Age of Consent"],
      ["The Cure", "A Forest"],
      ["Depeche Mode", "Enjoy the Silence"],
      ["Talking Heads", "This Must Be the Place (Naive Melody)"],
      ["David Bowie", "Heroes"],
      ["Fontaines D.C.", "A Hero's Death"],
      ["IDLES", "Never Fight a Man With a Perm"],
    ],
  },
  // classic rock
  {
    years: [5, 4, 3, 2, 2, 2, 2, 2],
    artists: [
      ["Pink Floyd", "Time"],
      ["Led Zeppelin", "Ramble On"],
      ["The Beatles", "Here Comes the Sun"],
      ["Fleetwood Mac", "Dreams"],
      ["The Rolling Stones", "Gimme Shelter"],
    ],
  },
  // hip hop
  {
    years: [4, 5, 6, 7, 7, 8, 8, 6],
    artists: [
      ["Kendrick Lamar", "Money Trees"],
      ["J. Cole", "No Role Modelz"],
      ["Tyler, the Creator", "EARFQUAKE"],
      ["Frank Ocean", "Nights"],
      ["A Tribe Called Quest", "Electric Relaxation"],
      ["MF DOOM", "Doomsday"],
      ["Madvillain", "Accordion"],
      ["J Dilla", "Don't Cry"],
      ["Nas", "N.Y. State of Mind"],
      ["Mos Def", "Mathematics"],
      ["Run the Jewels", "Close Your Eyes (and Count to Fuck)"],
      ["Kanye West", "Runaway"],
      ["Travis Scott", "SICKO MODE"],
      ["Vince Staples", "Norf Norf"],
      ["Danny Brown", "Ain't It Funny"],
    ],
  },
  // french rap
  {
    years: [8, 8, 6, 4, 2, 1, 1, 1],
    artists: [
      ["Orelsan", "Basique"],
      ["Nekfeu", "On verra"],
      ["PNL", "Au DD"],
      ["Lomepal", "Trop beau"],
      ["Damso", "Macarena"],
      ["SCH", "A7"],
      ["Booba", "92i Veyron"],
      ["IAM", "Je danse le Mia"],
      ["MC Solaar", "Nouveau Western"],
      ["Vald", "Désaccordé"],
    ],
  },
  // french pop
  {
    years: [1, 2, 3, 5, 6, 6, 6, 5],
    artists: [
      ["Stromae", "Alors on danse"],
      ["Angèle", "Balance ton quoi"],
      ["Christine and the Queens", "Tilted"],
      ["Pomme", "on brûlera"],
      ["Clara Luciani", "La grenade"],
      ["Juliette Armanet", "Le dernier jour du disco"],
      ["L'Impératrice", "Agitations tropicales"],
      ["Polo & Pan", "Canopée"],
      ["La Femme", "Où va le monde"],
    ],
  },
  // chanson
  {
    years: [0, 2, 2, 1, 1, 2, 3, 3],
    artists: [
      ["Serge Gainsbourg", "Bonnie and Clyde"],
      ["Françoise Hardy", "Tous les garçons et les filles"],
      ["Jacques Brel", "Ne me quitte pas"],
      ["Édith Piaf", "La vie en rose"],
    ],
  },
  // jazz
  {
    years: [0, 0, 1, 3, 5, 7, 9, 11],
    artists: [
      ["Miles Davis", "So What"],
      ["John Coltrane", "Naima"],
      ["Bill Evans", "Waltz for Debby"],
      ["Herbie Hancock", "Chameleon"],
      ["Chet Baker", "My Funny Valentine"],
      ["Thelonious Monk", "'Round Midnight"],
      ["Nina Simone", "Feeling Good"],
    ],
  },
  // new jazz and soul
  {
    years: [1, 1, 2, 3, 5, 7, 8, 9],
    artists: [
      ["Kamasi Washington", "Truth"],
      ["BADBADNOTGOOD", "Lavender", "Confessions", "Time Moves Slow"],
      ["Robert Glasper", "Afro Blue"],
      ["Thundercat", "Them Changes"],
      ["Erykah Badu", "On & On"],
      ["D'Angelo", "Untitled (How Does It Feel)"],
      ["Solange", "Cranes in the Sky"],
      ["Anderson .Paak", "Come Down"],
      ["Marvin Gaye", "What's Going On"],
      ["Stevie Wonder", "Superstition"],
      ["Curtis Mayfield", "Move On Up"],
    ],
  },
  // grooves
  {
    years: [0, 0, 1, 2, 3, 5, 7, 8],
    artists: [
      ["Fela Kuti", "Zombie"],
      ["Tony Allen", "Secret Agent"],
      ["Khruangbin", "Maria También"],
      ["Ali Farka Touré", "Savane"],
      ["Tinariwen", "Sastanàqqàm"],
      ["Buena Vista Social Club", "Chan Chan"],
    ],
  },
  // piano and ambient
  {
    years: [0, 7, 9, 5, 3, 3, 4, 4],
    artists: [
      ["Nils Frahm", "Says"],
      ["Ólafur Arnalds", "Near Light"],
      ["Max Richter", "On the Nature of Daylight"],
      ["Philip Glass", "Glassworks: I. Opening"],
      ["Ludovico Einaudi", "Nuvole bianche"],
      ["Brian Eno", "1/1"],
      ["Hania Rani", "Glass"],
      ["Ryuichi Sakamoto", "Merry Christmas Mr. Lawrence"],
    ],
  },
  // metal
  {
    years: [10, 6, 3, 2, 1, 1, 2, 1],
    artists: [
      ["Metallica", "Master of Puppets"],
      ["Black Sabbath", "Paranoid"],
      ["Gojira", "Silvera"],
      ["Mastodon", "Blood and Thunder"],
      ["Tool", "Schism"],
      ["Deftones", "Change (In the House of Flies)"],
      ["Slayer", "Raining Blood"],
      ["Iron Maiden", "The Trooper"],
      ["Opeth", "Ghost of Perdition"],
      ["System of a Down", "Toxicity"],
      ["Rage Against the Machine", "Killing in the Name"],
      ["Nirvana", "Come as You Are"],
    ],
  },
  // pop
  {
    years: [1, 3, 4, 4, 4, 5, 5, 5],
    artists: [
      ["Dua Lipa", "Levitating"],
      ["The Weeknd", "Blinding Lights"],
      ["Billie Eilish", "bad guy"],
      ["Charli xcx", "Vroom Vroom"],
      ["Robyn", "Dancing On My Own"],
      ["Lorde", "Ribs"],
      ["Lana Del Rey", "Video Games"],
      ["Rosalía", "DESPECHÁ", "LA FAMA", "MALAMENTE"],
    ],
  },
  // city pop
  {
    years: [0, 0, 1, 3, 5, 4, 3, 2],
    artists: [
      ["Tatsuro Yamashita", "RIDE ON TIME", "Christmas Eve", "SPARKLE"],
      ["Mariya Takeuchi", "Plastic Love"],
      ["Casiopea", "Asayake"],
      ["高中正義", "BLUE LAGOON"],
    ],
  },
  // folk
  {
    years: [3, 5, 5, 4, 3, 3, 4, 4],
    artists: [
      ["Bon Iver", "Holocene"],
      ["Sufjan Stevens", "Mystery of Love"],
      ["Fleet Foxes", "White Winter Hymnal"],
      ["Nick Drake", "Pink Moon"],
      ["Big Thief", "Paul"],
      ["Phoebe Bridgers", "Motion Sickness"],
      ["Simon & Garfunkel", "The Sound of Silence"],
    ],
  },
];

// MusicBrainz and ListenBrainz want to know what is calling.
const plain = globalThis.fetch;
globalThis.fetch = (url, options) =>
  plain(url, {
    ...options,
    headers: { ...options?.headers, "User-Agent": "groove-galaxy-example/1.0" },
  });

const list = SCENES.flatMap((scene) =>
  scene.artists.map(([name, ...tracks], place) => ({ name, tracks, years: scene.years, place })),
);
await api.identify(list);

const facts = await Promise.all(
  list.map(async ({ name }) => ({
    ...(await api.describe(name)),
    tags: await api.tags(name),
    cover: await api.artwork(name),
  })),
);

const others = new Map<string, string>();
for (const { neighbours } of facts) {
  for (const n of neighbours) others.set(n.id, n.name);
}
const ids = [...others.keys()];
const at = new Map(ids.map((id, i) => [id, i]));

const file: ExampleFile = {
  names: ids.map((id) => [id, others.get(id)!]),
  artists: list.map(({ name, tracks, years, place }, i) => ({
    name,
    id: facts[i].id,
    track: tracks[0],
    tags: facts[i].tags,
    cover: facts[i].cover,
    similar: facts[i].neighbours.map((n) => [at.get(n.id)!, n.score]),
    years: years.map((share) => Math.round((share * 34) / (1 + place * 0.45))),
  })),
};
for (const a of file.artists) {
  if (!a.id || !a.similar.length || !a.cover) console.warn("incomplete:", a.name);
}
const json = JSON.stringify(file);
writeFileSync(new URL("../public/example.json", import.meta.url), json);
console.log(`${file.artists.length} artists, ${ids.length} neighbours, ${json.length} bytes`);
