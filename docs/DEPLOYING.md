# Deploying for your community

Open Bike Map is designed to be re-skinned for a new community by forking the
repo and editing a small, well-marked set of files — no rewrite. This is the
end-to-end checklist. A condensed version is at the [bottom](#checklist).

## Prerequisites

- Node.js and pnpm pinned in [`.nvmrc`](../.nvmrc) and [`package.json`](../package.json)
- A free **[Mapbox](https://account.mapbox.com/)** account (map rendering,
  vector tilesets, terrain)
- **Python 3.10+** — only if you have mountain bike trails to process
- A host for the build — **Vercel** works with zero config
- A **Postgres** database for Payload admin and published routes (step 10).
  The public map can use configured trail and attraction fallbacks without it.

## 1. Fork and run locally

```bash
git clone https://github.com/<you>/bikemap.git
cd bikemap
pnpm install
cp .env.example .env.local
pnpm dev                       # http://localhost:3000
```

The public map shows an unavailable state until you add a Mapbox token.

For a multi-city checkout, `?city=<id>` overrides hostname and
`NEXT_PUBLIC_CITY_ID` selection on public pages. For example, use
`http://localhost:3000/?city=bend` to test Bend without restarting the dev
server. Invalid city ids are ignored and fall back to the normal hostname/env
resolution.

## 2. Mapbox setup

1. In [Mapbox Studio](https://studio.mapbox.com/), create (or duplicate) a map
   **style**. Note its style URL (`mapbox://styles/<user>/<id>`).
2. Create a **public access token** at
   <https://account.mapbox.com/access-tokens/> (starts with `pk.`). Scope it to
   your domains.
3. Put the token **and your style URL** in `.env.local`:
   ```
   NEXT_PUBLIC_MAPBOX_TOKEN=pk.your_token_here
   NEXT_PUBLIC_MAPBOX_STYLE_URL=mapbox://styles/<you>/<your-style-id>
   ```
   Set both in your host's environment for production.

> **You must set your own style.** The default belongs to the upstream Mapbox
> account, and its `composite` source mixes Mapbox's tilesets with private
> `swuller.*` ones. With any other token that composite 404s and Mapbox drops
> the **whole basemap** with no visible error — you get trails and overlays
> floating on a blank background. If your map looks like that, this is why.

## 3. Branding — `src/config/site.config.ts`

One file controls app identity. Edit every field:

| Field | Used for |
|---|---|
| `name` / `shortName` | Page title, welcome modal, PWA manifest, iOS title |
| `description` / `tagline` | Meta description, PWA manifest, welcome modal |
| `url` | Canonical link |
| `themeColor` / `backgroundColor` | PWA theme + splash (match your brand) |
| `storageKeyPrefix` | Cookie / localStorage key prefix — **pick your own** so it's distinct per deployment |

Brand colors also live in the `@theme` block of `src/app/(frontend)/globals.css` as `--color-app-primary` / `--color-app-secondary` (the `app-primary` / `app-secondary` classes).

## 4. Geography — `src/config/map.config.ts`

| Field | What to set |
|---|---|
| `mapbox.styleUrl` | Comes from `NEXT_PUBLIC_MAPBOX_STYLE_URL` (step 2) — no code change needed |
| `defaultView` | `center` `[lng, lat]`, `zoom`, `pitch`, `bearing` — where the map opens |
| `gbfs.baseUrl` | Your city's [GBFS](https://gbfs.org/) feed, or remove the bike-share layer if there's none |
| `region.name` / `region.displayName` | Your region's slug and display name |

## 5. Content data — `src/data/`

Replace the route and trail seed data, bike shops, and local resources with
your own. See [Data files](DATA.md) for their fields. Add points of interest
under **Map content → Attractions** in Payload and select the city when
publishing each listing.

## 6. Routes and curated trails

- **Routes** — publish Route records in Payload; Casual mode reads them from
  `/api/map/routes?city=<city>`. Imported routes store normalized geometry plus
  provenance. To reuse an existing curated trail, choose “Existing trail” and
  select a same-city Trail; its current line, distance, and bounds then drive
  the route automatically. “Mapbox Studio layer” is an explicit transitional
  source for a known layer, not a fallback when database geometry fails.
- **Trails** — prepare a WGS84 GeoJSON file with one `MultiLineString` feature
  per curated trail, seed it into Payload, and configure the city layer with
  `/api/map/trails?city=<city>` plus the static file as
  `geojsonFallbackUrl`. Each `MountainBikeTrail.trailName` must match the
  feature's `Trail` property.

Chattanooga's source is an ESRI shapefile; its checked-in converter performs
the reprojection and grouping:

```bash
python scripts/prepare_chattanooga_trails.py /path/to/Chattanooga_Regional_Trails_4.shp
pnpm prepare:chattanooga-measurements
pnpm db:seed:chattanooga
```

The measurement step requires `NEXT_PUBLIC_MAPBOX_TOKEN`. It uses the same
measurement code as Payload and regenerates both the checked-in summaries and
static elevation profiles before the seed imports them with the geometry.

## 7. Trail elevation pipeline (optional)

Only if you have mountain bike trails. `pnpm backfill:elevation` measures a
database trail that has geometry but no stored profile. The bundled Bend and
Chattanooga seeds already include their prepared profiles; the legacy Python
script remains available for the historical Mapbox-vector-tile workflow.

Run against a deployed database, pass the site's URL so its public trail cache
is expired when the run finishes. Saves made by a script can't expire it
themselves, and the sidebar would show the old numbers for up to a day. The
script signs in to that site as an admin to do it: it reads
`PAYLOAD_ADMIN_EMAIL` and `PAYLOAD_ADMIN_PASSWORD`, or asks in the terminal.

To reach the production database, pull its variables into a file outside the
repository and pass that file explicitly. `pnpm backfill:elevation` loads
`.env.local`, which normally points at a local database, so call the script
directly. `PAYLOAD_SECRET` is a sensitive Vercel variable and pulls as a
placeholder; the script's trail writes don't use it, so give this one process
a throwaway secret:

```bash
vercel env pull /tmp/production.env --environment=production --scope <team> --yes
PAYLOAD_SECRET=$(openssl rand -hex 32) npx tsx --env-file=/tmp/production.env \
  scripts/backfill-elevation-profiles.ts --city=bend --force --dry-run
PAYLOAD_SECRET=$(openssl rand -hex 32) npx tsx --env-file=/tmp/production.env \
  scripts/backfill-elevation-profiles.ts --city=bend --force \
  --site-url=https://www.ridebend.org
rm /tmp/production.env
```

Check that the dry run reports the city's expected trail count before writing.
To expire the cache on its own:
`pnpm cache:expire-trails -- --site-url=https://www.ridebend.org`.

For an individual trail, the Payload admin's **Measurements** tab renders the
stored chart. It recalculates from saved geometry, or repopulates the bundled
profile for a style-owned trail that has no CMS line.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r scripts/requirements.txt
python scripts/add_trail_elevation.py          # all trails
python scripts/validate_trails.py              # sanity-check
```

This populates the script-generated fields documented in [DATA.md](DATA.md).

## 8. Ride-recording elevation tiles — `public/terrain/` (optional)

The ride recorder corrects noisy GPS altitude against pre-cached Mapbox
Terrain-RGB tiles served locally from `public/terrain/{z}/{x}/{y}.png` (see
`src/utils/dem.ts`). **The committed tiles cover the Chattanooga area only**
(z13, ~21 MB).

This degrades gracefully: for points outside the cached tiles, recorded rides
keep their raw GPS altitude — nothing breaks, but ride elevation profiles are
less accurate. For your region, either:

- **Skip it** — delete `public/terrain/` and ship without DEM correction, or
- **Regenerate it** — cache z13 Terrain-RGB tiles covering your area under
  `public/terrain/13/{x}/{y}.png` (256px `mapbox.terrain-rgb` tiles). There is
  no script for this yet; it's a manual tile fetch.

## 9. Brand assets — `public/`

Replace with your own:

- **Logos** — `public/Bike-Chatt_Logo-*.svg` (referenced by the About page;
  rename and update the paths in `src/app/about/page.tsx`)
- **Icons** — `favicon.png`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`
- **iOS splash screens** — `public/splash/*`
- **README screenshots** — `screenshot-splash.png`, `screenshot-route.png`

## 10. Content backend — database and admin (optional)

Skip this and the map still works: it renders from the checked-in data in
`src/data/`. Add it and you get `/admin`, where someone without a GitHub account
can edit trails.

Any Postgres works — Neon, Supabase, RDS, your own. No extensions needed.

### Environment variables

Set these wherever you host, **and for every environment you want the admin in**
— a variable scoped to Development only does nothing for a deployed site, which
is the easiest mistake to make here.

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `DATABASE_URL_UNPOOLED` | Direct connection for migrations when the runtime URL uses a pooler |
| `PAYLOAD_SECRET` | Signs admin sessions. Generate your own: `openssl rand -base64 32` |
| `DATABASE_SSL` | Set to `disable` for a local database with no TLS |

### Run the migrations

Schema changes go through committed migrations; Payload's development `push`
is off. Vercel runs `pnpm run ci`, which applies migrations before a
**production** build and skips them in previews. Plain `pnpm build` only builds
the application. For a manual deployment or initial database setup, load the
target database credentials and run:

```bash
pnpm db:migrate
pnpm db:seed:bend   # optional starter data
```

For manual deployments, apply any pending migrations before serving the new
code. To inspect migration status with the same direct connection:

```bash
PAYLOAD_MIGRATING=true pnpm payload migrate:status
```

On Vercel, `vercel env pull` gets you the connection string without copying it
by hand.

`pnpm db:migrate` selects `DATABASE_URL_UNPOOLED` when it is set, falling back
to `DATABASE_URL` for databases without a separate pooler. Application traffic
continues to use `DATABASE_URL`.

Preview builds share production data and must not migrate that database. See
the preview and production database policy below for schema-changing PRs.

### First sign-in

Visit `/admin`. With no users yet it offers a create-first-user form; after that
the route is closed to anyone signed out.

### Elevation charts

Chattanooga's seed imports prepared profiles alongside its geometry. For any
trail that has geometry but still lacks a stored profile, run:

```bash
pnpm backfill:elevation
```

It samples terrain only, never Overpass, so it is safe to run over everything
and safe to re-run. Expect the summary numbers to shift slightly — it remeasures
them with the same maths the chart uses, so the two can't disagree.

## 11. Deploy

```bash
pnpm build      # verify the production build locally
```

On **Vercel**, one project can serve every city and one Neon database can hold
all of their content. Rows are scoped by the required `city` field; splitting a
city out later is a data move and environment-variable change, not a different
application schema.

```bash
# Link the repository to its Vercel project.
vercel link

# Provision one shared Neon resource in the same region as the app. Payload
# owns admin authentication, so Neon Auth is not needed.
vercel integration add neon \
  --name bikemap-global \
  --plan free_v3 \
  --metadata region=iad1 \
  --metadata auth=false

# Pull the pooled runtime URL and direct migration URL locally.
vercel env pull .env.local --yes
```

Set `PAYLOAD_SECRET`, `NEXT_PUBLIC_MAPBOX_TOKEN`,
`NEXT_PUBLIC_MAPBOX_STYLE_URL`, `NEXT_PUBLIC_CITY_ID`, and
`NEXT_PUBLIC_CITY_HOST_MAP` for **Production, Preview, and Development**. The
Neon integration supplies `DATABASE_URL` (pooled application traffic) and
`DATABASE_URL_UNPOOLED` (schema migrations).

### Preview and production database policy

"Preview uses the same database as production" means that the running preview
application connects to the same Neon database with the same Payload secret.
It sees the same content and users, and an admin edit made from a preview is a
real edit that production will also see. Browser login cookies are scoped to a
hostname, so an administrator may still need to sign in separately on a preview
URL with the same credentials.

It does **not** mean that a preview build may change the shared database schema:

| Vercel environment | Data and admin accounts | Application writes | Schema migrations during build |
|---|---|---|---|
| Preview | Shared with production | Live; visible in production | Skipped |
| Development | Shared when configured with the shared URLs | Live; visible in production | Skipped |
| Production | Shared global database | Live | Applied through `DATABASE_URL_UNPOOLED` |

This separation prevents an unmerged commit from changing the database under
the currently deployed production code. It also prevents previews for different
branches from racing to apply incompatible migrations.

For a schema-changing pull request, the deployment sequence is:

1. The preview build skips migrations and runs against the current production
   schema.
2. The change is reviewed and merged. Until then, its application code must
   remain compatible with the current schema.
3. The production build applies the committed Payload migrations through
   `DATABASE_URL_UNPOOLED`.
4. Vercel starts serving the new production code against the migrated schema.

The tradeoff is deliberate: a preview can exercise shared accounts, content,
and normal writes, but it cannot fully exercise a new schema before the
production deployment. Use a separate Neon branch or database when a change
requires pre-merge migration testing; do not point that isolated preview at the
global database.

A database-free fork skips migrations and still builds the checked-in fallback
map.

Seed the bundled cities into the same fresh database after the initial migration.
The commands are idempotent. Bend's command also seeds its eight Casual routes.

```bash
pnpm db:migrate
pnpm db:seed:attractions
pnpm db:seed:chattanooga
pnpm db:seed:bend
```

Production builds run `pnpm db:seed:attractions` after migrations. The seed
imports the bundled attractions once and preserves later edits and deletions.
They also run `pnpm db:seed:bend-routes` and
`pnpm db:seed:chattanooga-routes` after migrations. The former derives Bend's
eight rows from the committed bike network. The latter ensures Chattanooga's
five not-yet-migrated Studio routes have Payload records. Both preserve a row
whose geometry source was deliberately migrated. Chattanooga's Riverwalk
import remains manual because its verified GIS archive is not committed.

Any Node host also works: set the same variables, run `pnpm run ci`, then
`pnpm start`.

## Checklist

- [ ] `.env.local` has `NEXT_PUBLIC_MAPBOX_TOKEN`
- [ ] Vercel has one shared Neon resource with pooled and unpooled URLs
- [ ] `PAYLOAD_SECRET` is set in every deployed environment
- [ ] Payload migrations and both city seeds have completed
- [ ] `src/config/site.config.ts` — name, description, URL, colors, storage prefix
- [ ] `src/config/map.config.ts` — style URL, default view, GBFS, region
- [ ] `src/data/*` — routes, trails, shops, POIs ([DATA.md](DATA.md))
- [ ] Route layer IDs and trail tileset wired to Mapbox Studio
- [ ] Trail elevation script run (if you have MTB trails)
- [ ] `public/terrain/` DEM tiles regenerated or removed (ride-recording elevation)
- [ ] `public/` brand assets replaced
- [ ] `pnpm build` passes; host env var set
- [ ] *(if using the admin)* `DATABASE_URL` and `PAYLOAD_SECRET` set on the host
- [ ] *(if using the admin)* `pnpm db:migrate` run against the deployed database
- [ ] *(if using the admin)* first user created at `/admin`

## Isolate previews that change the database schema

The default Vercel preview shares production's database and skips migrations.
A branch that introduces collections or renames theme fields can therefore build
successfully while `/admin` fails at runtime with a missing-column error.
`getThemeCss` falling back to defaults does not repair Payload's own queries.

For a preview that needs a newer schema, use the Neon CLI to create a database
branch from the project's default branch. Keep its parent ID explicit. Set an
expiration only for temporary previews that will not outlive that expiration.
Use `neon connection-string` for the new branch: pooled for `DATABASE_URL`,
direct for `DATABASE_URL_UNPOOLED`.

If control-plane access is unavailable but the existing Postgres role can
create databases, a separate database on the same compute also isolates the
preview schema and records. Create an empty database, copy the source's public
schema and data with `pg_dump`/`pg_restore` using a client at least as new as the
server, and change the database name in both connection strings. Never restore
into the source database. This shares compute capacity, unlike a Neon branch.

Set those two values as **branch-specific preview** variables in Vercel, then
set `PREVIEW_DATABASE_ISOLATED=true` for that same Git branch. The CI build now
applies committed migrations and route syncs to the isolated database before
building. Production and other previews keep their existing configuration.

```bash
neon branches create --project-id PROJECT --parent PARENT --name pr-143
# Retrieve connection strings directly into local secret files; do not paste
# them into an issue or PR. Scope each Vercel variable to this Git branch.
vercel env add DATABASE_URL preview --git-branch trail-editor-tools < pooled-url.txt
vercel env add DATABASE_URL_UNPOOLED preview --git-branch trail-editor-tools < direct-url.txt
printf true | vercel env add PREVIEW_DATABASE_ISOLATED preview --git-branch trail-editor-tools
```

If a branch-specific variable already exists, use `vercel env update` instead of
`add`. Redeploy after changing the variables. Check `/admin`, the collection
list, and a saved draft; a green build alone does not validate the admin.
Never apply a preview's migrations to the shared production database to make
its preview work.
