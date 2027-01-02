# Palavra Bíblica do Dia — the publisher

**There is no server.** A cron publishes each day's puzzle to Nostr at 00:00
UTC, and the app reads it back. The app half lives in `src/lib/palavra/`.

The app was already a Nostr client for everything social — the daily ranking,
streaks, duels, leagues — so putting the puzzle on the same transport removes
an entire moving part: nothing to keep online, no CORS, no rate limiting, no
hosting bill. The archive comes free, because every past day is still an event
on the relays.

Until `VITE_PALAVRA_PUBLISHER_PUBKEY` is set the app falls through to
`src/lib/palavra/mock.ts`, which serves the same shape from a built-in pool of
fifteen verses. The game is fully playable in that mode; the UI badges it as
demo data.

## Setup

**1. Install and generate the publisher key.**

```bash
cd server/palavra
npm install
npm run keygen
```

`keygen` prints a keypair:

```
PALAVRA_NSEC=nsec1…                  # keep secret — this signs the puzzles
VITE_PALAVRA_PUBLISHER_PUBKEY=079e…  # public — give this to the app
```

**Generate it once and keep it.** Rotating the key orphans every puzzle already
on the relays, the archive included, and every client would need the new pubkey
before it could load anything.

**2. Give the pubkey to the app.** It is compiled in, not read at runtime — see
"Deploying the app" below.

**3. Check the pool.**

```bash
npm run verify
```

**4. Run it.**

Put the key in a file rather than in the command, and load it from there:

```bash
install -m 600 /dev/null /etc/palavra.env   # then add: PALAVRA_NSEC=nsec1…
set -a && . /etc/palavra.env && set +a && npm start
```

`PALAVRA_NSEC=nsec1… npm start` works, and is worth avoiding: the key lands in
your shell history, in `ps` output while the process starts, and in anything
that captures the command line. It is the one value in this system whose
disclosure lets someone else sign puzzles your users' clients will accept.
`npm run keygen` prints it once, to stdout — treat that output the same way.

That is `publish.js --watch`, and it is the whole schedule — no cron needed.
On every wake it:

1. **asks the relays which days it already has** and publishes whatever is
   missing, oldest first;
2. sleeps until the next 00:00 UTC (plus five seconds), then repeats.

Working the gap out from the relays rather than from a local record is what
makes it robust: a box that was rebuilt, restored from backup, or simply off
for a week catches up by itself on the next start, and a second publisher
running somewhere else won't double-post. On a brand-new key the first run
seeds up to 60 days of archive in one go, which is intentional — it gives the
date picker somewhere to go.

The sleep target is recomputed from the clock each cycle rather than
accumulated, so drift and suspend/resume can't gradually walk the schedule off
midnight. A failed cycle is logged and retried on the next wake instead of
killing the process, and since the gap check will still see that day as
missing, nothing is lost.

**Keeping it alive.** Anything that restarts a process will do — systemd:

```ini
# /etc/systemd/system/palavra.service
[Unit]
Description=Oremus Palavra publisher
After=network-online.target

[Service]
WorkingDirectory=/srv/mora/server/palavra
ExecStart=/usr/bin/node publish.js --watch
EnvironmentFile=/etc/palavra.env     # PALAVRA_NSEC=nsec1… — mode 600
Restart=always
RestartSec=30

[Install]
WantedBy=multi-user.target
```

Keeping the nsec in an `EnvironmentFile` rather than the unit keeps it out of
`systemctl show` and process listings.

### Or let GitHub Actions do it

`.github/workflows/palavra.yml` runs the publisher on a schedule, so you don't
need a machine of your own. Add the key as a repository **secret** named
`PALAVRA_NSEC` (Settings → Secrets and variables → Actions), and it starts on
the next hour. There is also a manual trigger that takes an optional date.

Use this **or** `npm start`, not both.

Two things to know about GitHub's scheduler, which is why the workflow looks
the way it does:

- **Scheduled runs are best-effort.** They are routinely delayed, sometimes by
  most of an hour, and are dropped when the runner queue is busy. That is why
  it runs hourly with `--backfill 60` instead of once at midnight — publishing
  is idempotent and asks the relays what already exists, so the extra runs cost
  one query each and a missed midnight is caught by the next hour.
- **GitHub disables scheduled workflows after 60 days of repository
  inactivity.** If puzzles quietly stop appearing, check that first.

### If you'd rather use cron

`npm run backfill` is idempotent and safe to run as often as you like:

```cron
CRON_TZ=UTC
5 0 * * *  cd /srv/mora/server/palavra && set -a && . /etc/palavra.env && set +a && /usr/bin/node publish.js --backfill 7 >> /var/log/palavra.log 2>&1
```

Three things bite here that `--watch` avoids:

- **`. file` does not export.** `PALAVRA_NSEC=nsec1…` sourced into a shell is a
  shell variable, and a child process never sees it — the job would exit 1 on
  every run with "PALAVRA_NSEC is not set". `set -a` around the source marks
  the assignments for export, and it leaves the file in the plain `KEY=value`
  form that systemd's `EnvironmentFile=` requires (that directive rejects
  `export`), so one file serves both.
- **Cron runs in the machine's local timezone** unless `CRON_TZ=UTC` is set. If
  the box is ahead of UTC the job asks for a date `publish.js` considers to be
  in the future and publishes nothing.
- **`node` needs an absolute path**, because cron's `PATH` is minimal and a
  version manager's shim won't be on it.

### Backfilling

```bash
node publish.js 2026-08-08     # one specific day
node publish.js --backfill 7   # last 7 days, skipping any already published
```

A failed run is not a lost day. The puzzle is a pure function of the date
(hash → verse index), so re-running produces byte-identical output — which is
what makes a cron acceptable here where it normally wouldn't be. Publishing
ahead of the current UTC day is refused: it would put tomorrow's answer on a
public relay today.

Relays default to the same five the app uses — literally the same, both read
`src/relays.json`, so there is no second list to keep in step. Add or remove a
relay there and the app and the publisher change together. Override for one run
with `PALAVRA_RELAYS` (comma-separated); leaving it unset **or empty** gets the
defaults.

That last part is not a detail. A puzzle published only where the app doesn't
look is a day with no puzzle for everyone, and the failure is silent from both
ends: the publisher reports the date as sent, and the app just says no puzzle
has been published yet.

## Deploying the app

The app is a static build, so GitHub Pages (or any static host) is enough —
there is nothing to run. Vite inlines `VITE_*` **at build time**, so the
publisher pubkey has to be present when the bundle is built, not at runtime.

For GitHub Pages, `.github/workflows/deploy.yml` passes them through. Set them
as repository **variables** (Settings → Secrets and variables → Actions →
Variables), not secrets:

| Variable | Value |
|---|---|
| `VITE_PALAVRA_PUBLISHER_PUBKEY` | the hex pubkey from `keygen` |
| `VITE_NOSTR_RELAYS` | leave unset unless overriding the defaults |

Variables rather than secrets because both end up verbatim in the shipped
JavaScript — marking them secret would hide them from your build log while
publishing them to every visitor. `PALAVRA_NSEC` is the only real secret and it
never goes near the app build; it lives on whatever machine runs the cron.

If `VITE_PALAVRA_PUBLISHER_PUBKEY` is missing at build time the app silently
falls back to the demo mock in production, so it is worth confirming after the
first deploy that the puzzle matches what you published.

## Why the key exists

Anyone can publish an event claiming to be today's puzzle. The pinned publisher
pubkey is the only thing that lets a client tell the real one apart, so the app
filters by author **and** re-checks `event.pubkey` and the signature after the
relay answers — a hostile relay is free to reply with whatever it likes.

That is the only secret in the whole system. Nothing signs *results*: those are
self-reported (see below).

## The event

Kind `30078`, addressable, one per day:

```jsonc
{
  "kind": 30078,
  "pubkey": "<publisher>",
  "tags": [
    ["d", "mora-palavra-p:2026-08-08"],
    ["date", "2026-08-08"],
    ["t", "morapalavra"],
    ["client", "mora-palavra"]
  ],
  "content": "{ …the puzzle, as JSON… }"
}
```

`content`:

```jsonc
{
  "date": "2026-08-08",                 // UTC day
  "ref": "João 1,1",
  "full": "No princípio havia o Verbo; o Verbo estava em Deus; e o Verbo era Deus.",
  "verse": "No princípio havia o {{blank}}; o {{blank}} estava em Deus; e o {{blank}} era Deus.",
  "length": 5,
  "answerHash": "…",                    // sha256(`${date}:${FOLDED_ANSWER}`), hex
  "answerCipher": "…",
  "nextPuzzleAt": 1786233600            // epoch seconds; the next 00:00 UTC
}
```

- `verse` — the verse with the placeholder token **`{{blank}}`** where the
  hidden word goes. It may appear **more than once**: where a verse repeats the
  word, every occurrence is blanked, or the answer sits in plain sight beside
  its own gap. That is what makes João 1,1 playable at all. Keep the accents.
  Max 220 characters, though the pool aims at 35–110 — the card sits directly
  above the board, and a long verse pushes the keyboard off a laptop screen.
- `full` — optional. The same passage unblanked, shown alongside the reference
  once the game is over. Carried in the payload rather than linked out: the
  translation already lives in the pool, so a few hundred extra bytes mean the
  verse reads in place and still reads offline. Same 220-character cap.
- `length` — letters in the **folded** answer, 5 to 8 inclusive. The board is
  drawn from it.
- `answerHash` — `sha256(date + ":" + FOLDED_ANSWER)`. Lets the client
  recognise a win.
- `answerCipher` — base64 of the answer **with its accents**, uppercased and
  UTF-8 encoded, XOR'd bytewise with `sha256("mora-palavra-v1:" + date + ":0")`.

  Note the asymmetry, and it is deliberate: **`answerHash` covers the folded
  form, `answerCipher` carries the accented one.** Guessing is accent-free, but
  the reveal shows the real spelling — printing "SALVACAO" as the answer to a
  Portuguese verse misspells it in front of the reader. So `SALVAÇÃO` is ten
  UTF-8 bytes while `length` is 8; the client decodes as UTF-8 and folds with
  `normalizeWord` before scoring. Encode the bytes, not the characters.
- `nextPuzzleAt` — optional; the client computes the next 00:00 UTC itself
  otherwise. It ignores a value in the past or more than 48h out.

**Answer normalization** must match `normalizeWord()` in
`src/lib/palavra/game.ts` exactly, or wins won't register:
NFD → strip `\p{Mn}` → uppercase → drop everything outside `A-Z`.
`palavra.js` is this side's copy; if the two drift the day becomes unwinnable
with no visible cause, which is why the client re-checks the deciphered answer
against `answerHash` on load and refuses the puzzle rather than serving a
broken board.

## Rollover: 00:00 UTC, globally

The puzzle day is the **UTC** day, the same for everyone.

Not each player's local midnight. Results are ranked partly by how fast the
word was solved, and a per-timezone rollover would spread one "day" across a
26-hour window — someone in UTC+14 finished before someone in UTC-11 had
started. One clock for everybody is the only way that ranking compares like
with like. The client uses `formatUTCDate`, not its local date, throughout.

## What this does and doesn't protect

The client scores guesses locally, which means **the answer must reach the
browser** — you cannot mark a wrong guess without the whole word. So it travels
in `answerCipher`, XOR-obfuscated. That is obfuscation, not encryption: anyone
who opens devtools can recover it, and the code says so.

And nothing countersigns a finished game, so **results are self-reported**. A
player can publish an event claiming a win they didn't earn. That is a
deliberate trade for a system with no server and a social graph owned entirely
by its users. What *is* enforced is a NIP-13 proof of work on each published
result (`src/lib/palavra/pow.ts`), which makes minting a thousand fake entries
expensive without pretending to say anything about any single one.

## Known weak point: relay retention

The archive is only as durable as the relays. If they prune old events, past
days stop loading. Mitigations, in order of effort: run `--backfill` on a
schedule so recent days are re-pushed; add a relay that keeps history; or pin
the events with a paid relay. The puzzle being deterministic means nothing is
ever truly lost — it can always be republished.

## Monthly podium badges

`badges.js` awards NIP-58 badges to the top three of a finished month.

```bash
npm run badges-dry-run          # standings, publishes nothing
npm run badges                  # award last month
node --experimental-strip-types badges.js 2026-07
```

It signs with the same `PALAVRA_NSEC` that signs the puzzles, and that is the
point: a badge means something only because a *known* key issued it, and
clients already pin this one. A badge anyone could mint for themselves would be
worth nothing, so there is no client-side version of this.

Per place, per month, two events:

| Kind | What | `d` / `a` |
| --- | --- | --- |
| 30009 | badge definition | `mora-palavra-2026-07-1` |
| 8 | the award, naming one winner | `30009:<publisher>:mora-palavra-2026-07-1` |

A third, kind 30008, is deliberately absent. NIP-58 has the **recipient**
publish that to show a badge on their profile, so it belongs to the app and to
the winner's choice. Nothing here writes to anyone else's profile.

The art is one shape per month in gold, silver and bronze, rendered by
`npm run make-badge-art` in the repo root and committed to `public/badges/` as
`palavra-{MM}-{place}.png`. Each month carries a theme, which also opens the
badge's description:

| Month | Theme | Shape |
| --- | --- | --- |
| 01 | Santíssimo Nome de Jesus | IHS |
| 02 | Sagrada Família | family with halos |
| 03 | Quaresma | crown of thorns |
| 04 | Santíssimo Sacramento | chalice and host |
| 05 | Maria | Our Lady of Fátima |
| 06 | Sagrado Coração de Jesus | the heart with flames, thorns, cross and blood |
| 07 | Antigo Testamento | Noah's ark under the rainbow |
| 08 | Imaculado Coração de Maria | heart with a flame and a wreath of roses |
| 09 | Antigo Testamento | the Tablets of the Law |
| 10 | Santo Rosário | rosary |
| 11 | Almas | candle |
| 12 | Natal | star of Bethlehem |

Easter moves, so the month holding Easter Sunday wears `palavra-pascoa-{place}.png`
("Mês da Páscoa", the cross in a burst of light) in place of its usual medal:
March in a year like 2027, April in most. The date comes from
`src/lib/palavra/easter.ts`.

Months awarded before these existed keep the open book at
`palavra-{place}.png`, so those files must stay: signed definitions point at
them.

The shapes are Material Symbols (Apache-2.0), path data verbatim from
`google/material-design-icons`, plus plain geometry where Material has no sign
for it — not emoji, whose good renderings live in proprietary fonts, which makes
a PNG traced from one a licensing problem.

PNG rather than SVG because a good number of Nostr clients refuse SVG, and an
image format half the audience won't render defeats the point of putting badges
on a profile. The generator has no dependencies: it flattens the path's curves,
scanline-fills them with the nonzero rule SVG specifies, downsamples for
antialiasing, and wraps the result in the three chunks a PNG needs around a
`node:zlib` stream.

Set **`PALAVRA_APP_URL`** — or **`BASE_URL`**, which is the name the repository
variable uses and which this accepts too — to where the app is served, e.g.
`https://mora.app/`, so the definitions can point at that art. The app itself
reads its own URL off `window.location`, which is no help here. Left unset,
definitions are published with no image — valid NIP-58, and better than a
definition carrying a broken URL that clients will cache. Because definitions
are addressable, art can be moved later without reissuing a single award: the
awards point at the coordinate, not at a picture.

With the URL set, a place whose art isn't being served as an image is held back
and the run fails, so it shows up. The next day's run awards it, because a run
skips a place once it is awarded and so could never add the art afterwards. If a
place is still held when its month ends, the job moves on to the next month, so
award it by hand with its `YYYY-MM`.

## Scheduling the awards

`.github/workflows/badges.yml` runs the job daily at 03:00 UTC and always
targets *last* month, so the podium is awarded on the 1st. The app never sends a
game from a month that has ended, and the job ignores any sent after it; the
rest of the month is a retry window. Daily rather than once, on the 1st, for the same reason the puzzle publisher runs hourly: GitHub's
scheduled jobs are best-effort, and a once-a-month job that gets skipped is a
month with no podium. Every run after a successful one does nothing but a
query, because the job asks the relays what it has already awarded.

That retry window is load-bearing rather than belt-and-braces. The job declines
any month it could not read in full, so a day when a relay is down is a day it
awards nothing and needs another chance tomorrow.

It needs `PALAVRA_NSEC` as a secret and `BASE_URL` as a variable; without the
latter it still runs and warns, publishing badges with no art.

**Why it imports from `src/`.** The podium is computed with the app's own
reader and the app's own scoring rule — `results.ts` and `scoring.ts` — not
with copies of them. A second implementation of "who won" is a badge on the
wrong profile the first time the two disagree, handed out silently, once a
month, to someone who then has it forever. That is why those two modules import
nothing that needs a browser, and why this runs under
`--experimental-strip-types`.

**Two things it refuses to do**, both because an award is a permanent public
event naming a person and there is no unsaying it: it will not award a month
that has not finished (`--dry-run` still shows the standings), and it will not
award a place twice — it checks the relays for an existing award first.

## The verse pool

`verses.js`, text taken verbatim from the **Bíblia dos Capuchinhos** corpus at
`../portuguese-capuchine-translation`, checked verbatim against it by
`npm run verify`. One translation throughout: `verse` and `full` are the same
passage, and the `length` the board is drawn from comes from that wording, so
mixing sources would show a player a gap that doesn't match the answer.

**Licensing is settled.** These are not public-domain texts, but the rights are
held by this project's owner, who also develops the Bíblia dos Capuchinhos app
the translation comes from. Reprinting the verses here is a use they can grant
themselves. Anyone forking this and pointing it at a different corpus does not
inherit that, and should check their own source before publishing.

### How a day gets its verse

A shuffled cycle, not `hash(date) % pool`. Hashing straight to an index looks
fine and isn't — it's the birthday problem, and measured against this pool it
repeated a verse on **140 days of a 365-day year** while never showing about
150 of them at all.

Instead, days are counted from a fixed epoch and the pool is walked in a
permuted order. Each complete pass through all 1482 verses is **reshuffled with
a new seed**, so every verse appears exactly once per cycle and the next cycle
deals a different order. With 1482 entries a cycle runs about 4.1 years. That
is a per-cycle guarantee, not a minimum gap: a verse dealt late in one cycle can
come back early in the next.

It stays a pure function of the date, which is what makes backfilling safe: any
republish of the same day produces byte-identical output.

**Two things will re-deal every day, past and future** — adding or removing
entries in `verses.js` (the pool size is part of the arithmetic), and changing
`EPOCH_MS`. Neither matters for days that were never published, but avoid
force-republishing a day that is already out: players would see the archive
change under them. The re-deal is immediate: the publisher reads
`VERSES.length` for every date, so additions can turn up from the next
unpublished day, and that day may also land on a verse already published under
the old pool size. Keep the pool append-only.

### Choosing the hidden word

Two rules, in this order.

**It must be reachable, but not obvious.** A proper noun buried in a genealogy
is unreachable. But a word the clause hands over is a first-guess solve, and the
early pool was full of them: more than a third of days fell on guess one. The
tells are the last word of a fixed phrase (`homem e mulher`, `pães sem
fermento`), a word echoed nearby (`bênção` beside `Abençoa-me`), or the one noun
the whole clause points at. Aim for context that narrows the answer to a handful
of plausible words, three to six, and let the coloured letters decide among
them. Knowing the text should still give you the edge.

**It should carry theological or scriptural weight, in the large majority of
cases.** The game is *Palavra Bíblica do Dia*; the word revealed at the end
should be worth revealing. Two kinds qualify:

- *Doctrinal vocabulary* that fits the 5–8 letter window — graça, pecado,
  justiça, verdade, aliança, perdão, espírito, glória, oração, profeta, templo,
  bênção, salvação, redenção, eterna, reino, batismo, parábola, promessa,
  refúgio. (Much of the richest vocabulary is simply too long: `misericórdia`
  is 12 letters, `ressurreição` 13. Don't chase them.)
- *Central scriptural imagery* — pastor, cordeiro, videira, rebanho, semente,
  colheita, rocha, jugo, coroa, armadura, lâmpada, tesouro, herança, vinha.

What doesn't qualify: ordinary nouns that merely happen to sit in a verse
(`montes`, `cidade`, `tempo`, `casa`), and grammatical filler (`fostes`,
`alguma`, `nenhuma`) — those are unguessable as well as uninteresting.

Aim for roughly 70% weighted rather than 100%. Where the two rules conflict,
**reachability wins**.

An excerpt is marked with `…` where it was cut, and must be a contiguous,
verbatim span — never a paraphrase or a stitched-together shortening.
