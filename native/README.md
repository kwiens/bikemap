# Bikemap native app (Expo)

The public map as an iOS and Android app. The web app runs unchanged inside a
`react-native-webview`; this app supplies what a browser cannot do well:

| Need | How |
|---|---|
| Accurate GPS | `expo-location` at `BestForNavigation`, streamed to the page over the bridge instead of the WebView's own geolocation prompt. |
| Screen stays on while tracking or recording | `expo-keep-awake`, held while the page asks for it. |
| Compass | `watchHeadingAsync`, for the map's heading-up mode. |
| Sharing a GPX or a link | The system share sheet (`expo-sharing`, `Share`). |

The bridge contract is [`../docs/guides/native-shell.md`](../docs/guides/native-shell.md).
Its TypeScript source of truth is `../src/platform/native/protocol.ts`, which
this app imports directly (as `@bikemap/platform/native/protocol`, through
`metro.config.js` and `tsconfig.json`), so the two sides are type-checked
against each other.

## Layout

```
native/
├── app.config.ts        # Per-city, per-variant app config; permissions; plugins
├── eas.json             # Build profiles (development / preview / e2e / production, per city)
├── .eas/workflows/      # preview.yml (build or update), e2e.yml (Maestro on simulator + emulator)
├── .maestro/            # Maestro flows, run by e2e.yml
├── scripts/expo-skill.mjs  # `pnpm skill`: Expo's agent skills, read on demand
├── index.ts, App.tsx    # Entry: splash hold, safe areas, status bar
├── metro.config.js      # Adds ../src/platform as a watch folder
└── src/
    ├── MapShell.tsx     # The WebView: navigation policy, recovery, error screen
    ├── site.ts          # Which site this build wraps (from app.config `extra`)
    ├── links.ts         # Deep links → pages of the site
    ├── network-errors.ts
    ├── bridge/host.ts   # Answers the page's commands; pure, tested
    ├── recording/       # Background ride recording: journal, controller, lock-screen
    │                    # time and distance; pure, tested
    └── adapters/        # expo-location (incl. the background task), keep-awake,
                         # compass, share sheet, the journal's files, the lock
                         # screen (Live Activity on iOS, notification on Android)
modules/ride-notification/  # Local Expo module (Android): rewrites the recording
                            # notification's text
```

`ios/` and `android/` do not exist in the repository. Expo generates them at
build time from `app.config.ts` (Continuous Native Generation).

## Working on it

This is its own package with its own lockfile. Install here, not at the
repository root:

```bash
cd native
pnpm install
pnpm check      # typecheck + unit tests
pnpm doctor     # expo-doctor
```

Three environment variables shape a build. `eas.json` sets the first two per
profile:

| Variable | Values | Effect |
|---|---|---|
| `BIKEMAP_CITY` | `chattanooga` (default), `bend` | Name, bundle id, URL scheme, site. Each city is a separate app. |
| `APP_VARIANT` | `development`, `preview`, `production` (default) | `development` gets its own bundle id (`….dev`) and scheme so it installs beside the store app, and may load plain `http`. |
| `BIKEMAP_SITE_URL` | any http(s) origin | Load another deployment instead of the city's production site. |

A development build reads its config from the dev server, so the site can be
switched without rebuilding:

```bash
BIKEMAP_SITE_URL=https://bikemap-git-my-branch.vercel.app pnpm start
BIKEMAP_SITE_URL=http://192.168.1.20:3000 pnpm start    # the web dev server on your LAN
```

## Building, without a Mac

Nothing here needs Xcode or Android Studio. Builds, signing and store
uploads run on Expo's servers (EAS); the only local tools are Node, pnpm and
`eas-cli`.

### One-time setup

```bash
pnpm add -g eas-cli
eas login
eas init                       # creates the Expo project for Bike Chatt
```

Bike Chatt is the `@bikemap/bikechatt` project; its id is already in
`CITIES.chattanooga.easProjectId` in `app.config.ts`. For Bend, run
`BIKEMAP_CITY=bend eas init`: the config is dynamic, so `eas init` prints the
id and exits with an error instead of writing it. Paste it into
`CITIES.bend.easProjectId`. That id also switches on over-the-air updates.

iOS needs an [Apple Developer Program](https://developer.apple.com/programs/)
membership ($99/year; enrol on the web). Android needs nothing to build, and
a Google Play developer account to publish.

EAS uploads only `native/` and `../src/platform/` (see `../.easignore`),
about 200 KB, not the whole repository.

### Android: a development build on a phone

```bash
eas build --platform android --profile development
```

Install the APK from the QR code on the build page, then:

```bash
pnpm start                     # same Wi-Fi; or `pnpm start --tunnel`
```

Open the app and pick the dev server. The page is inspectable from desktop
Chrome at `chrome://inspect` in every non-production build.

### iOS: a development build on an iPhone

```bash
eas device:create              # choose "Website"; open the link on the iPhone and install the profile
eas build --platform ios --profile development
```

Sign in to Apple when asked and let EAS create the certificate and
provisioning profile; they are stored on Expo's servers, and no Mac is
involved. Install from the QR code on the build page, enable Developer Mode on
the phone (Settings → Privacy & Security), then `pnpm start` as above.

Then run `eas credentials --platform ios` once and add an App Store Connect
API key, so later builds and uploads need no Apple sign-in or 2FA prompt.

Things that bite the first time:

- On a new membership Apple can take a day or two to process a device, and
  the first build fails until it does.
- A new test device means a new provisioning profile: `eas build:resign`
  adds it to an existing build without rebuilding.

### iOS with no iPhone either

`development-simulator` and `preview-simulator` build unsigned simulator apps
(no Apple account needed). Expo's cloud simulators run them in a browser tab:

```bash
eas build --platform ios --profile preview-simulator
eas simulator:start --platform ios --type agent-device --build-id <id>
eas simulator:control screenshot.capture --output ./shot.png
eas simulator:stop
```

Cloud simulators need a paid Expo plan and their commands are still marked
experimental; check
[the current docs](https://docs.expo.dev/eas/simulators/introduction/) before
relying on the flags above. A simulator has no GPS hardware, so it proves
layout and the bridge, not ride recording.

### TestFlight and the stores

```bash
eas build --platform ios --profile production --auto-submit
eas build --platform android --profile production --auto-submit
```

Build numbers are counted by EAS (`appVersionSource: remote`); the marketing
version is `version` in `app.config.ts`.

Background ride recording adds review steps on both stores:

- **Google Play.** In Play Console, App content: the **foreground
  service** declaration for type `location`: the rider starts a ride, the
  service keeps recording it with the screen off, its notification shows
  for the whole ride, and it ends when the ride does. Play asks for a short
  video of exactly that (Record, the notification, locking the screen,
  Finish). The app does not ask for `ACCESS_BACKGROUND_LOCATION`
  (`blockedPermissions` keeps any library from adding it), so there is no
  background-location declaration.
- **App Store.** The `location` background mode needs a justification in
  the review notes: rides are started by the rider and keep recording while
  the screen is off, with the location indicator showing, under "while
  using" permission only. The "while using" purpose string in
  `app.config.ts` says so and must stay true. App Privacy answers: precise
  location, linked to no identity, used for app functionality. Expect the
  reviewer to try recording with the screen off. Add that a Live Activity
  shows the ride's time and distance on the lock screen while it records
  and ends when the rider finishes (see "Lock screen while recording").

### Shipping a JavaScript-only change

```bash
APP_VARIANT=preview eas update --branch preview --message "Fix the retry button"
```

Set the same `APP_VARIANT` and `BIKEMAP_CITY` the target builds were made
with. Updates are matched to builds by a fingerprint of the native project
*and* the app config, and the update's config replaces the build's at
runtime: without the variables the update is published as a production
Chattanooga one, which no preview or Bend build will ever be offered.

Anything that touches `app.config.ts` plugins, permissions or native
dependencies needs a new build instead. The site itself is not part of this
at all: it updates on every load.

### Workflows

Two EAS workflows, both started by hand because builds count against the
plan's monthly quota:

```bash
eas workflow:run .eas/workflows/preview.yml   # ship to preview builds
eas workflow:run .eas/workflows/e2e.yml       # Maestro smoke test, iOS + Android
```

`preview.yml` fingerprints the native project: where a preview build with
the same native code exists it publishes an update to the `preview` channel,
otherwise it builds. `e2e.yml` builds with the `e2e` profile (simulator and
emulator, no signing credentials) and runs `.maestro/` against both; the
screenshots and screen recordings are in each test job's "Maestro Test
Results" artifact on expo.dev. That is the only automated way to watch the
iOS app run without a Mac, and it needs a paid Expo plan: on the free plan
`eas workflow:validate` rejects the Maestro jobs. Both workflows are
Bike Chatt only for now.

Maestro reads the WebView through the accessibility tree, so flows find
elements by visible text; DOM ids and data attributes are not exposed on iOS.

## How the pieces fit

1. `MapShell` passes `injectedJavaScriptObject={{ bikemap: HOST_INFO }}`:
   the protocol version and the capabilities this app provides. The page
   reads it and routes its device needs over the bridge instead of the Web
   APIs.
2. The page posts commands with `window.ReactNativeWebView.postMessage`.
   `MapShell` accepts them only from the site's own origins and hands each to
   `createBridgeHost`, which validates it and drives the adapters. "The
   site" is the configured host with and without `www.`: production serves
   one and redirects the other, and a WebView that trusted only one of them
   would send its own home page to the system browser.
3. The host answers by injecting `window.__bikemapNative.receive(json)`.
4. A new document (reload, navigation, a fresh web process) releases
   everything the previous page held: GPS watch, compass, screen hold. The
   app learns of one from a script it injects into every document, not from
   `onLoadStart`: on Android that also fires for every `history.pushState`,
   which the page does whenever a rider selects a trail.
5. A ride is the exception: it is recorded by a background location task
   (`src/adapters/recording-task.ts`, defined at module scope and imported
   first from `index.ts`) into a journal on disk (`src/recording/journal.ts`),
   and only the page's `recording/stop` ends it. A reload or a killed web
   process does not: the next page adopts the ride and replays the fixes it
   missed. A killed app does: without "Always" nothing restarts the task, so
   on the next launch the host marks the ride interrupted and the page turns
   what was stored into its usual crash recovery. See "Ride recording" in
   `../docs/guides/native-shell.md`.
6. Saved rides live in the app, not only in the WebView: `src/rides/store.ts`
   answers `rides/*` and the page keeps IndexedDB as a mirror. See "Saved
   rides" below.
7. The splash screen stays up until the page sends `page/ready`: after
   Mapbox has drawn the map, or as soon as a page with no map mounts. Not
   `onLoadEnd`, which fires over the page's grey "Loading map…" placeholder.
   `SPLASH_TIMEOUT_MS` (8 s) caps it, and an error screen lifts it at once.
8. Haptics are a capability like the others: the page sends
   `haptics/play` with why (`selection`, `success`, `warning`) and
   `src/adapters/haptics.ts` plays it through `expo-haptics`. On Android
   that is `performHapticFeedback` (follows the system's touch-feedback
   setting), not the vibrator. `expo-haptics` adds Android's `VIBRATE`
   permission, a normal one granted at install with no store declaration.
   In the page, `html[data-native-shell]` marks the app for its
   touch-only CSS (`src/app/(frontend)/globals.css`).
9. Home-screen shortcuts and GPX files arrive as links, which
   `incomingLink` (`src/links.ts`) sorts into a page to open, a file to read
   or an Android share to collect. See "Shortcuts and GPX files" below.

Decisions worth knowing before changing `MapShell`:

- **The WebView is drawn edge to edge on both platforms**, under the status
  bar, the notch or punch-hole, and the navigation bar or home indicator, as
  a native map app's map is. A light scrim under the status bar keeps its
  dark icons legible over any part of the map. The page keeps its controls
  clear with its `--safe-*` insets, which apply on every side only when
  `<html data-edge-to-edge>` says it is inside the app; a browser or PWA lays
  out as before. iOS reports the insets through `env(safe-area-inset-*)`.
  Android WebView does too, but only from version 136 (fullscreen) and 144
  (any size), and Play updates WebView on its own schedule, so on Android
  the app also passes the insets from `useSafeAreaInsets()` as CSS
  properties (`src/bridge/safe-area.ts`), at document start and on every
  change, and the page takes the larger. Contract:
  `../docs/guides/native-shell.md` "Safe areas".
- **On Android the app makes room for the keyboard.** Android 15 enforces
  edge-to-edge, which turns `adjustResize` into a no-op, and a WebView older
  than 139 does not shrink its viewport for the keyboard either. `MapShell`
  ends the WebView above the keyboard (React Native's `keyboardDidShow`
  height plus the navigation bar) and reports a bottom inset of 0 meanwhile.
- **A dead web process is replaced, not reloaded.** Both platforms kill a
  backgrounded WebView's process under memory pressure, leaving a blank
  view. `MapShell` remounts the WebView when the app is next active. The
  page's in-memory state is gone at that point, which is why a ride in
  progress relies on the page's IndexedDB checkpoints plus, while it is
  recorded in the background, the host's journal.
- **External links leave the app.** Only the site's origin loads in the
  WebView; everything else goes to the system browser.
- **The site's host is a `WKAppBoundDomains` entry, and the WebView limits
  navigation to it.** That is the only way WKWebView runs the site's
  offline service worker. Off-site links already leave for the OS, and
  injection is refused only in frames that are not app-bound, so the bridge
  is unaffected. A dev build pointed at the plain-http LAN server lists
  nothing and sets no limit. See `../docs/guides/offline.md`.
- **The app opens offline after one online launch.** The site's service
  worker answers from saved copies: the page, our trails and routes, and
  elevation profiles already viewed. The Mapbox basemap is not cached, so it
  is blank. `MapShell`'s offline screen is only for a launch with nothing
  saved.

## Saved rides

Rides kept only in WebView storage are lost whenever the app's data goes:
on uninstall, and with Android's "Clear storage". Neither platform documents
whether WebView storage survives a backup restore. WebKit's source excludes a
new origin from iOS backups for its first day. Android's restore of WebView
files is undocumented, and its cloud backup is skipped entirely above
25 MB. Both platforms treat WebView storage as evictable when the disk runs
low: Android's WebView refuses `navigator.storage.persist()`, and iOS grants
it only to `WKAppBoundDomains`. The app now lists its site there for the
offline service worker (see "Decisions" above), but the page does not ask
for persistence, and a grant would not survive an uninstall or a restore
anyway. So the app keeps its own copy:

- **Where.** `src/adapters/ride-files.ts` writes one file per ride plus
  `index.json` to `Documents/rides` (iOS) or `files/rides` (Android), through
  `expo-file-system`. The logic is in `src/rides/store.ts`, pure and tested
  against `src/rides/memory-files.ts`. The protocol, and how the page
  reconciles its IndexedDB mirror with this store (which is also how rides
  saved before this existed are copied up), is "Saved rides" in
  `../docs/guides/native-shell.md`.
- **Compact ride files.** A ride's track is stored as a flat list of small
  whole-number changes from one point to the next (`src/rides/ride-file.ts`,
  format `bikemap-ride/2`), in units of 1e-7° (about 1 cm), 1 cm of altitude
  and 1 ms. Those units are below GPS accuracy. On a realistic one-hour
  track a point takes 16 bytes instead of 107 as plain JSON, so a file is
  15% of the size. No compression library is involved, the file is still
  JSON, and plain-JSON rides from earlier builds still read.
- **Why files, not `expo-sqlite`.** A ride is a document that is written once,
  renamed rarely and always read whole. Files fit that, and the index is a
  small summary list. `expo-file-system` (58.0.16) is already in the build,
  while `expo-sqlite` would be a new native module and so a new store build.
  With files, this can ship to existing installs with `eas update`.
- **Backed up, on purpose.** These directories are in the rider's own device
  backups (iCloud or a computer on iOS, Auto Backup and device-to-device
  transfer on Android). A ride is precise location history, so this was
  weighed. Excluding it would bring back the loss this store exists to
  prevent, a new phone included. The backups belong to the rider: iCloud and
  Android backups are encrypted, and the files are not readable by other
  apps or shown in Files. Android's cloud backup stops for the whole app past
  25 MB. That is about 450 hours of riding at one fix a second in the
  compact format, against about 70 hours as plain JSON. Device-to-device
  transfer has no such cap.
- **The recording journal is backed up too, for now.** The journal
  (`src/adapters/journal-files.ts`) is also in `Documents`. It holds only
  the unsaved fixes of a ride in progress and is deleted when the ride
  stops, so a backup catches it only if one runs mid-ride. Leaving it there
  is deliberate, because both alternatives are worse:
  - `Paths.cache` is purged under storage pressure, possibly mid-ride,
    which defeats the journal.
  - `expo-file-system` cannot exclude a file from backup, so a real
    exclusion needs native code: Android backup rules through a config
    plugin (`data_extraction_rules.xml` and `full_backup_content`), and
    `isExcludedFromBackup` on iOS through a local module. Either means a
    new store build that has to be checked on devices.
- **What still loses rides.** Uninstalling the app deletes these files as
  well. Only a server copy would survive that, and there is none.

## Shortcuts and GPX files

**Home-screen shortcuts** (long-press the icon): "Record a ride" and
"Trails near me", defined once in `shortcuts.json`. Each opens the map with
`?action=record` or `?action=trails-near-me`, through the link
`bikechatt:///?action=…` (`shortcutLink`), which the page acts on once
(`../src/utils/launch-action.ts`, "Launch actions" in
`../docs/guides/native-shell.md`).

- **Android**: static shortcuts written by `withAndroidShortcuts` in
  `app.config.ts` (`res/xml/shortcuts.xml`, two vector icons, two labels).
  Each is a plain VIEW intent for that link, so a cold start reads it with
  `Linking.getLinkingURL()` and a warm one gets the `url` event: no native
  code.
- **iOS**: `UIApplicationShortcutItems` in Info.plist (SF Symbols), and a
  local module, `modules/bikemap-shortcuts` (Swift, iOS only, autolinked from
  `modules/`), whose app-delegate subscriber keeps the chosen action until
  JavaScript takes it (`src/adapters/shortcuts.ts`). A quick action is not
  a URL on iOS, and under SDK 58's scene life cycle a cold-start one is
  delivered while React Native is still loading, before any event listener
  exists. `expo-quick-actions` (6.0.2, the community module) reads only the
  pre-scene launch options and posts its event to nobody at that point, so
  it misses cold starts; Expo has no first-party module for this.

**GPX files.** A file the rider opens with the app or shares to it is read
here, bounded at 5 MiB (`src/import/incoming-file.ts`, over
`src/adapters/incoming-files.ts`), and held by the bridge host until the page
takes it (`import/*`). The page parses and validates it and shows it as an
unsaved ride with "Save to My Rides".

- **Android, "Open with"** (Files, Downloads): a VIEW intent filter on
  `content:` URIs for the MIME types a GPX arrives with
  (`GPX_MIME_TYPES`; `application/octet-stream` included, because files
  saved from the web often carry nothing better, so the app is offered for
  other binary files too and the page turns those away). `file:` links are
  refused on Android: from another app they could name this app's own files.
- **Android, share sheet**: `expo-sharing`'s config plugin (Android only)
  adds the SEND filter; a running app gets `bikechatt://expo-sharing`, and
  `takeSharedFileUris` reads the shared `content:` URIs from the module, then
  clears them. A cold start has no launch link for a share (expo-linking
  reads the intent before expo-sharing gives it that link), so `MapShell`
  takes any waiting share at startup regardless (`launchFileUris`). The
  module's "resolved" payloads are not used: they copy the whole file to the
  cache with no size bound.
- **Android, streamed files**: a provider may serve a `content:` URI as a
  pipe, which expo-file-system's `FileHandle` cannot read (it seeks first).
  Such a file is copied, after the size check, into
  `cache/bikemap-imports/` as a stream, read with the same bound, and
  deleted (`readFileStart`).
- **iOS, Files and the share sheet**: `CFBundleDocumentTypes` for
  `com.topografix.gpx` (declared under `UTImportedTypeDeclarations`), with
  `LSSupportsOpeningDocumentsInPlace` false. iOS copies the file into
  `Documents/Inbox/` and opens the app with its URL; only URLs in that
  folder are read, and the copy is deleted once read. A document type puts
  the app in the share sheet's app row without a share extension, which
  would need an app group, a second target and its own signing.

### Checking shortcuts and GPX files

Verified on the Android emulator (API 36, a release build of the
`development` variant pointed at the web dev server through `adb reverse`):

- Both shortcuts appear on a long press of the icon, with their icons.
  "Record a ride" from a cold start opened the map, asked for location, then
  for notifications (the recording service), and started recording; from a
  warm start it started a ride without prompts. "Trails near me" cold and
  warm opened the MTB list, closed the sidebar on the phone layout, and
  centred the map on the rider; warm, during a ride, the ride carried on
  (adopted after the page reloaded).
- A GPX shared from Files: turned away with a toast while a ride was
  recording; shown after it, with its line, distance and elevation chart,
  and saved to My Rides (listed with the recorded rides). "Open with" from
  Files cold and warm: the track opens; a file that is not a GPX gets
  "… is not a GPX file"; a 6.9 MB file is refused by the app without being
  read ("… is too large to open (the limit is 5 MB)").
- After the PR #176 review fixes (release build of the `development`
  variant, Android 16): a GPX shared from Files to the app while it was not
  running opened with its track and chart (before, a cold share was
  dropped). A GPX served through a pipe by a test provider
  (`ParcelFileDescriptor.createPipe()`, shared cold) opened the same way.
  A cold "Record a ride", finished, then a renderer crash (DevTools
  `Page.crash`) reloaded the page without `?action=record` and started no
  second ride.
- Files and Downloads report a `.gpx` as `application/octet-stream`, which
  is why that type is in `GPX_MIME_TYPES`.

To repeat: `adb push track.gpx /sdcard/Download/`, then share or open it from
the Files app. `adb shell am start -a android.intent.action.VIEW -d
'bikechatt-dev:///?action=record' -n com.bikechatt.app.dev/.MainActivity`
fires the same intent as the shortcut.

**Needs an iPhone** (nothing iOS was run): the quick actions, cold and warm,
through `modules/bikemap-shortcuts` (the Swift has not been compiled; the
first EAS iOS build is its first build); "Open in Bike Chatt" from Files and
the app's place in the share sheet for a `.gpx`, which depend on the
document type and `UTImportedTypeDeclarations`; that the copy arrives in
`Documents/Inbox/` (the only `file:` URLs the app reads) and is deleted
after.

## First time on a device

None of this code has run on a phone: the machine it was written on has no
Mac and no Android SDK. Types, unit tests, both JS bundles and the generated
native projects are checked; behaviour that only exists on a device is not.
Check these first, in a preview build with the page open in `chrome://inspect`
(Android):

- **The bridge is up.** In the page console, `ReactNativeWebView.injectedObjectJson()`
  returns the host info, and tapping locate sends `geolocation/watch` and
  moves the dot. On iOS, the very first locate tap (permission prompt up)
  must still produce a moving dot afterwards.
- **A ride survives selecting a trail.** Start recording, select and deselect
  trails (the page rewrites its URL each time): the dot keeps moving.
- **Sharing.** Export a GPX and share a link; dismissing the sheet shows no
  error toast.
- **Leaving and returning.** An external link opens the browser, not the
  WebView. Background the app for a while with other apps open; on return
  the map is either still there or reloads, never blank.
- **Android back.** Back walks the page's history, and leaves the app from
  the first page. (`canGoBack` relies on an event after a same-document
  `goBack()`; if back does nothing at the root, that is why.)
- **Android keyboard.** Search inputs in the sidebar stay above the keyboard
  on Android 15+, where edge-to-edge is enforced.
- **Android without altitude.** Indoors on Wi-Fi positioning, the elevation
  of a recorded ride does not dip to 0.
- **Old engines.** The site is built for Chrome 111 and Safari 16.4, below
  which it can fail to run at all, and React Native installs on iOS 15.1 and
  Android 7. On the first page load the app reads the engine
  (`src/webview-engine.ts`: the System WebView's Chromium version from its
  user agent on Android, the OS version on iOS) and, below the floor, covers
  the map with an explanation, "Open the Play Store" on Android, and
  "Continue anyway". Check it on an emulator image with an old WebView (or
  with the minimum raised temporarily): the screen appears once, the store
  button opens Android System WebView's listing on Android 10 and later and
  Chrome's on Android 7–9 (where Chrome is the WebView), and "Continue
  anyway" leaves the map usable.
- **Saved rides move into the app.** Install a build without `rides` (or use
  the browser site's data in the same WebView), save a ride, then install
  this build: the ride list shows it, and `Documents/rides` (download the
  container from Xcode, or `adb shell run-as … ls files/rides`) holds it.
  Rename and delete a ride, force-quit, reopen: both stuck. Then clear the
  WebView's data only (or reinstall over a restored backup) and check that
  the list comes back from the app.
- **Background recording.** Nothing about it has run on a device. Work
  through "Checking background recording" below before a store build ships
  with it.
- **Offline.** Nothing about it has run on a device either; see "Checking
  offline" below.
- **Splash to map.** A cold launch on a normal connection goes from the
  splash straight to a drawn map: no grey "Loading map…" screen, no white
  flash. On a slow connection (Network Link Conditioner, or Android's
  emulated "edge"), the splash lifts at 8 s at the latest. Launched from a
  link to a page with no map (`bikechatt://about`), it lifts as soon as the
  page shows. First launch in airplane mode: the "You're offline" screen
  appears without waiting out the 8 s. In the page console,
  `document.documentElement.hasAttribute('data-native-shell')` is `true`.
- **Touch.** Long-press a sidebar button, a trail name, a marker and the map:
  no text selection, no callout or menu, and on iOS nothing lifts to drag.
  Double-tap a sidebar button and the map controls quickly: the page never
  zooms (the map itself still double-tap zooms). Tapping shows no grey
  highlight. Text still selects inside the search box.
- **Haptics.** Tap a route and a trail on the map and in the sidebar: one
  light tap each. Opening the app on a shared trail link plays nothing, nor
  does a trail detected under you while riding. Finish a ride long enough
  to save: one success. Mid-ride, lose GPS (walk into a building, or on
  Android toggle location off and on): one warning per loss, not one per
  error. With the system haptics switch off (iOS Sounds & Haptics, Android
  "Touch feedback"), nothing plays and nothing breaks. On Android below 11,
  where `CONFIRM` and `REJECT` do not exist, success and warning fall back
  to a short vibration: check it is felt and not harsh.

### Edge to edge

Both platforms draw the WebView edge to edge (see "Decisions" above). On an
Android emulator (Android 16, WebView 133, gesture and three-button
navigation, both orientations) everything below has been checked; on
phones, check it on an iPhone with a notch or Dynamic Island, one with a
home button, an Android 14 phone (edge to edge by opt-in) and an Android
15+ one (enforced), and on the newest and oldest System WebView you
support. Getting it wrong puts the menu and rides buttons where they
cannot be tapped.

1. **Does the page see the insets?** In the page console (Safari's Web
   Inspector or `chrome://inspect`):

   ```js
   const s = getComputedStyle(document.documentElement);
   ['top', 'right', 'bottom', 'left'].map((side) => s.getPropertyValue(`--safe-${side}`));
   document.documentElement.getAttribute('style'); // Android: what the app passed
   ```

   Each `--safe-*` must match the native insets in CSS pixels: portrait,
   landscape both ways (the camera cutout moves to a side), and back to
   portrait, without a reload. On Android the app's own values
   (`--native-safe-area-inset-*`) are there whatever the WebView reports;
   on a WebView 136 or later `env()` reports the same numbers, and the
   `--safe-*` values must not be their sum.
2. **Nothing sits under the system bars.** Menu, rides and compass
   buttons, the recording bar, the offline banner and toasts are below the
   status bar and clear of the cutout; the open sidebar's and rides panel's
   headers start below it; the Mapbox logo and attribution, and the phone
   elevation pane, are above the home indicator or gesture bar.
3. **The status bar stays readable.** `StatusBar style="dark"` is fixed in
   `App.tsx`, over `MapShell`'s light scrim. Check its icons over the map
   (pale streets and dark forest), the open sidebar header, and the welcome
   modal's dark backdrop.
4. **The keyboard.** With the sidebar search focused, the field and the
   results above the keyboard stay reachable: on Android `MapShell` ends the
   WebView above the keyboard, and `--safe-bottom` is 0 while it is open.
5. **No jump.** The splash-to-map handover and a rotation do not shift the
   controls after the first frame.

### Checking offline

Use a preview or production build (a development build pointed at the LAN
dev server has no service worker), with the page in Safari's Web Inspector
or `chrome://inspect`. On iOS, first confirm the worker exists: in the
console, `navigator.serviceWorker.controller` is not `null` after the first
launch. If `navigator.serviceWorker` is `undefined`, `WKAppBoundDomains` or
`limitsNavigationsToAppBoundDomains` did not make it into the build
(`npx expo config --type introspect` shows the Info.plist).

1. **First launch, no signal.** Fresh install, airplane mode on, open the
   app: "You're offline" with Try again, not "Can't reach". Turn airplane
   mode off and tap Try again: the map loads.
2. **One online launch is enough.** Fresh install, online: open the app, let
   the map and trails draw, open one trail's elevation chart. Swipe the app
   away. Airplane mode on (Wi-Fi off too).
3. **Opens offline.** Open the app: no error screen. The map shows the
   grey offline background (or leftover basemap tiles), the curated trails
   and routes, and the banner "You're offline. Trails and routes saved N
   minutes ago." The sidebar lists the trails with their stats.
4. **Charts.** Select the trail whose chart you opened in step 2, then one
   you never opened: both charts draw (every chart is saved in the
   background after the first launch; give it a minute on a slow link).
5. **Deep link.** With airplane mode still on, open a `bikechatt://` link to
   a trail (`xcrun simctl openurl` / `adb shell am start -d`, or a note with
   the link): the app opens on that trail.
6. **Recording offline.** Tap locate: the dot moves (GPS needs no network).
   Record a short ride, Finish: it saves and appears in ride history, with
   its elevation from GPS altitude. Older rides are still listed.
7. **Coming back.** Turn airplane mode off: the banner goes. Swipe the app
   away and reopen: the basemap is back and the banner does not show.
8. **A deploy reaches the next launch.** Deploy a visible change to the
   site (or point a preview build at a Vercel preview and push to it).
   Reopen the app online once: the change shows on that launch, not the
   one after.
9. **A content edit arrives.** Rename a trail in the admin, reopen the app
   online: the new name shows. Then offline: still the new name.
10. **Lost signal mid-session.** With the map open online, turn airplane mode
    on: the banner shows with an age of "just now", and selecting trails
    keeps working.
11. **Weak signal.** Online, connect to a network with no internet (a phone
    hotspot whose own data is off, or a captive portal) and reopen the app:
    after a few seconds the map draws from saved copies and the banner reads
    "Weak signal. Trails and routes saved …".
12. **Signal returns.** Open the app in airplane mode, then turn airplane
    mode off without closing it: the banner goes within a few seconds, and a
    trail edited in the admin meanwhile shows its new line.

### Checking background recording

Use a development or preview build (Expo Go cannot run the task), with the
page in Safari's Web Inspector or `chrome://inspect`, outdoors or with a
simulated route (Xcode's location simulation; Android Studio's emulator
route playback). After each ride, compare the saved track with where you
went.

Both platforms:

1. **Permission sequence.** Fresh install, tap Record: "while using", then
   on Android 13+ the notification prompt, and nothing else (no "Always",
   no settings page). The page console shows `recording/start` and a
   `recording/state` with `mode: "background"`.
2. **Screen off.** Record, lock the phone for 10 minutes while moving,
   unlock: the track has no straight-line gap and no "gap in track" toast.
3. **App switch.** Record, open another app (a map, the camera) for 5
   minutes, return: same result.
4. **Location refused.** Fresh install, refuse location at Record: the
   page reports it cannot record, and no task or notification starts.
5. **Reloaded page.** Record for a few minutes, then reload the page from
   the inspector's console (`location.reload()`): the ride is still
   recording, with no gap. Then the real case: record with the screen off
   and open enough heavy apps that the system reclaims the WebView, until
   returning shows the map reloading. The ride must still be recording with
   a complete track.
6. **Killed app.** Record a few minutes, then swipe the app away. iOS: the
   recording stops there. Open the app: the recovery banner offers the ride,
   with every point up to the swipe, and no task is running (no location
   pill). Android: the foreground service may outlive the activity; if the
   notification is still there, opening the app continues the ride with no
   gap, otherwise it behaves like iOS. Also force-stop the app from
   Settings (Android) mid-ride: recovery, as on iOS.
7. **Stop releases everything.** Finish the ride: the location indicator
   (iOS) or notification (Android) disappears within seconds, while the
   blue dot keeps working in the foreground.
8. **Pause.** Pause, lock the screen, move 500 m, unlock, resume: no points
   and no distance for the paused stretch.
9. **Revoked permission.** Mid-ride, switch location to "Never" in
   Settings: the page ends the ride and keeps it for recovery; no task keeps
   running afterwards.
10. **Long ride.** Record two hours with the screen mostly off: battery
    use is in line with other ride recorders, and Finish saves in a few
    seconds.

iOS only:

- The blue location pill shows while recording in the background, and
  disappears after Finish.
- Kill the app mid-ride and reopen it ten minutes later: the ride goes to
  recovery even if iOS re-registers the task at launch (the location pill
  appears briefly), and no fixes from after the gap join it.
- Reboot mid-ride: opening the app afterwards offers the ride for
  recovery.

Android only:

- The "Recording your ride" notification shows for the whole ride (Android
  13+ only after the notification prompt was allowed) and tapping it opens
  the app.
- Battery saver and an aggressive OEM (Samsung, Xiaomi) do not stop the
  foreground service within a 30-minute screen-off ride.
- Android 14+: the foreground service starts from the foreground without a
  `ForegroundServiceStartNotAllowedException` in `adb logcat`.

## Lock screen while recording

While a ride records in the background, the lock screen shows its riding
time and distance, as Strava and Garmin do. The numbers come from the host's
ride journal, not the page, so they stay right while the WebView is asleep
or gone.

**Recommendation: ship both.** Android is a small, local change to a
notification the app already shows. iOS needs an extension target, but
Expo's own `expo-widgets` builds it under CNG with no Swift of ours, so
the only new costs are review prose and one device check. Both are
implemented; neither has run on a device yet (see "Checking the lock
screen").

### What each platform shows

| | Android | iOS |
|---|---|---|
| Where | The "Recording your ride" foreground-service notification, on the lock screen and in the shade | A Live Activity: lock-screen banner, Dynamic Island (compact, minimal, expanded) |
| Moving | Title "Recording your ride", the distance ("4.2 mi"), and a running clock in the header | "Recording", a running timer, the distance |
| Auto-paused (stopped 3 s) | "Ride auto-paused", distance · frozen time | "Auto-paused", frozen time, distance |
| Paused | "Ride paused", distance · time, "Open Bike Chatt to resume or finish." | "Paused", frozen time, distance |
| Ride finished | The notification goes with the service | The activity ends at once |

The clock is never pushed every second. Android's notification chronometer
and SwiftUI's `Text(timerInterval:)` tick on their own from a start time, so
the app updates only when a pause starts or ends (at once) or the distance
changes (at most every 15 s), plus a 5-minute heartbeat
(`src/recording/lock-screen.ts`). When there is nothing to draw on (the
rider dismissed the notification, or iOS will not start an activity from the
background) it tries again every 5 s, not on every fix.

### How it is built

- **Totals.** `addFix` in `../src/platform/ride-totals.ts` folds each
  stored fix into a small `RideTotals` (distance, auto-pause time, the last
  point) with the page's rules: the 30 m accuracy limit, a new segment after
  a 15 s gap, auto-pause after three fixes under 0.5 m/s, and manual pauses
  from the journal. It lives in `src/platform/` because that is the web-app
  directory EAS uploads with the app; the page's `useRideRecording` takes
  its constants and distance formula from it, and
  `../src/hooks/useRideRecording.parity.test.ts` runs one ride through both
  and fails if their distance or riding time differ. The journal keeps the totals in its state file, written whenever the state
  is (every acknowledgement), and on load folds in the fixes stored since,
  so acknowledged fixes can still be dropped and a JavaScript reload loses
  nothing.
- **Refresh.** The location task calls `lockScreen.refresh()` after storing
  each delivery, which is what keeps it current with the WebView asleep
  (React Native's timers pause in the background on Android; the task does
  not). The recording controller also refreshes on start, pause and resume,
  and clears on stop and when a launch finds no live recording, which takes
  down a Live Activity left by a killed app.
- **Android** (`src/adapters/lock-screen-display.tsx`,
  `modules/ride-notification/`). expo-location cannot change its own
  notification: calling `startLocationUpdatesAsync` again restarts the
  location request and is refused from the background. The local module
  finds the service's notification by its channel (`<app>:<task name>`),
  rebuilds it with `Notification.Builder.recoverBuilder` (icon, tap action
  and flags kept) and reposts it under the same id, which is Android's
  documented way to update a foreground service's notification. It touches
  nothing when the service is not running, so it cannot leave a stray
  notification.
- **iOS** (`src/adapters/lock-screen-display.ios.tsx`). `expo-widgets`
  (58.0.31, first-party, stable since SDK 56) with `@expo/ui` (58.1.0). The
  layout is a JSX function marked `'widget'`, which babel-preset-expo turns
  into a string the extension runs in its own JavaScript runtime and draws
  with SwiftUI; it may use only `@expo/ui/swift-ui` components and its
  props. Its Android half (Jetpack Compose, Glance) is excluded from the
  Android build in `package.json` `expo.autolinking`.

### What it costs

| | Android | iOS |
|---|---|---|
| New native code | ~40 lines of Kotlin in a local module, autolinked | None of ours. `expo-widgets`' plugin generates an `ExpoWidgetsTarget` widget extension (bundle id `<app>.ExpoWidgetsTarget`), an App Group `group.<app>` on the app and the extension, and `NSSupportsLiveActivities` |
| New dependencies | None | `expo-widgets`, `@expo/ui` (iOS only) |
| Bundle | Unchanged | About 120 more JavaScript modules, the widget extension |
| Builds and signing | A new build (native code) | A new build. The first EAS build of each bundle id creates the extension's identifier, App Group and provisioning profile; EAS learns about the extension from `extra.eas.build.experimental.ios.appExtensions`, which the plugin writes. Expo still calls CNG app extensions "experimental". Log in to the Apple account when `eas build` asks, so it can register them |
| Minimum OS | Android 7 (API 24), already the floor | Live Activities need iOS 16.1; the extension's deployment target is 16.4, the app's own floor |
| Store review | Nothing new: the location foreground-service declaration already covers this notification | Mention the Live Activity in the review notes with the background-location justification. The App Store Review Guidelines say nothing specific about Live Activities |
| Update limits | Android drops notification updates past a few per second; this sends one every 15 s at most | Apple publishes no cap on updates the app makes itself (the documented budget is for push updates, unused here). An activity lasts at most 8 h in the Dynamic Island and 12 h on the lock screen, so a longer ride loses it; recording is unaffected. Content is capped at 4 KB; these props are about 150 bytes |
| Rider can turn it off | Hide the notification channel (the ride still records) | Settings › the app › Live Activities. Then nothing shows and nothing breaks |

Not taken: push updates (`enablePushNotifications`, a server and APNs
keys, for nothing the app cannot do itself) and `frequentUpdates`, which only
raises the push budget.

### Checking the lock screen

On a development or preview build, as part of "Checking background
recording":

1. Record, lock the phone: the time runs and the distance grows within 15 s
   of moving. Android shows them in the notification, iOS in a Live
   Activity (and the Dynamic Island on a phone that has one).
2. Stop for 5 s: "auto-paused" and the clock stops; ride on: it runs again
   from the same time. Pause and resume in the app: the same, at once.
3. Unlock and open the app: its time and distance match the lock screen's
   (to the second and to 0.1 mi).
4. Finish: the notification or activity is gone within seconds.
5. iOS: swipe the app away mid-ride; the activity stays (iOS keeps it),
   and within 15 minutes its clock stops and it reads "Not updating" (no
   update arrived before its stale date). Open the app: it is gone, and the
   ride is offered for recovery.
6. iOS: turn Live Activities off for the app, record: nothing on the lock
   screen, the ride records normally.
7. Android 13+ with notifications refused: no notification (as before),
   recording unaffected, and no `RideNotification` exception in
   `adb logcat`.

What could go wrong on a device and is not covered by tests: whether
iOS accepts local updates from an app kept running only by background
location (Apple documents that it does; developer reports are mixed), and
whether OEM Android skins redraw the reposted notification's chronometer.

## Measuring frame rate

`scripts/perf/` measures how smoothly the map and UI animate inside the app's
WebView, on an Android emulator or a phone with USB debugging. It drives the
page over Chrome DevTools with the browser's own synthetic touch gestures
(one-finger pans, two-finger pinches), a camera flight and the sidebar, and
records every animation frame, long main-thread tasks, and Android's own
frame statistics (`dumpsys gfxinfo`).

```bash
# A development or preview build showing the map, then:
node scripts/perf/measure.mjs --serial emulator-5554 --port 9333 \
  --throttle 4 --runs 5 --scenarios pan,pinch,fly,sidebar --out before.json
node scripts/perf/compare.mjs before.json after.json
```

- **Measure a production build of the site.** Point a development build at
  `next build && next start` (`BIKEMAP_SITE_URL=http://localhost:3100` for
  Metro, plus `adb reverse tcp:3100 tcp:3100`). Development mode is several
  times slower and would mislead.
- **Throttle the CPU.** An emulator borrows the desktop's CPU and holds 60 fps
  at full speed; `--throttle 4` (Chrome's mid-range phone) and `6` (low end)
  are where the map stops keeping up. GPU cost is not throttled: confirm on a
  phone.
- **Interleave comparisons.** Background load on the machine moves results by
  25% or more between back-to-back batches. Alternate short rounds of each
  variant and pool them with `pool.mjs`. `--setup '<js>'` applies a change in
  the live page (a style tweak, a layer removed), so an idea can be measured
  before it is written.
- **`--profile <prefix>`** records a CPU profile of each scenario (open the
  `.cpuprofile` in Chrome DevTools) and prints the functions with the most
  self time.
- Pass `--serial` and `--port` every time: with several emulators running, a
  default would drive someone else's app.
- Runs start from the map's centre when the harness connects (the city's
  default view right after the app opens) at zoom 14, and the harness leaves
  the map there when it finishes. `--center lng,lat` pins another spot.
  Compare results only between runs that started from the same place.

## Native map: the plan

The direction is native Mapbox tooling where it pays, and our own tile server
later. Those pull in different directions, so the order matters:

- **The Mapbox native SDK is only worth having while the basemap is
  Mapbox-hosted.** With our own tiles it still requires an account and still
  bills per monthly active user, and its offline system (TileStore) only
  downloads Mapbox-hosted tilesets. Mapbox GL JS on the web has the same
  shape: a token and a billed map load on every `Map`, whatever the tiles.
- **So "own tile server" means MapLibre**, native (`@maplibre/maplibre-react-native`)
  and web (MapLibre GL JS). MapLibre's offline packs work against any tile
  server.
- **Until then, a native map screen would use `@rnmapbox/maps`** (New
  Architecture only, needs just the public token, builds on EAS with its
  config plugin), written as a replaceable adapter: one module imports the
  map library, behind an interface for camera, selection, layer visibility
  and press events. If the first native map lands close to the tile switch,
  skip `@rnmapbox/maps` and go straight to MapLibre rather than integrate two
  native map libraries.
- **A native map under a transparent WebView is not on the table.** It ships
  in Cordova and Capacitor with custom touch routing; `react-native-webview`
  has no touch pass-through.

What keeps the switch cheap is mostly on the web side: one map-provider
config per city (style URL, token, glyphs, sprite, DEM source and encoding,
tile source URLs) instead of `mapbox://` references spread through the code,
our own lines kept as runtime GeoJSON rather than baked into the Studio
style, and no Mapbox-only style features (Standard, imports, slots).

## Not done yet

- **Shortcuts and GPX files on an iPhone.** See "Checking shortcuts and
  GPX files" for what has run on Android and what an iPhone has to show.
- **Saved rides on a device.** The store and the copy-up are unit-tested on
  both sides; nothing has run on a phone (see "First time on a device").
  The moves into place are not fsynced, and power loss right after a write
  on either platform is unverified.
- **Background recording on a device.** Built and unit-tested, never run on
  a phone: see "Checking background recording" and "Checking the lock
  screen". The iOS widget extension has been generated by `expo prebuild`
  but never compiled or signed: the first EAS iOS build is its first test. It also needs the store
  declarations under "TestFlight and the stores" before a production build.
  A ride ends if the OS kills the app (no "Always", by decision); what was
  recorded until then comes back as crash recovery.
- **Links that open the app are built but switched off.** Shared trail and
  route links (`https://www.bikechatt.com/?trail=…`) open the app once a
  city's entry in `cities.json` has the two identities the platforms check:
  - `appleTeamId`: the 10-character team id (developer.apple.com, Membership).
  - `androidCertSha256`: the signing certificate's SHA-256 fingerprint from
    `eas credentials -p android` after the first signed Android build, plus
    Play's app-signing fingerprint (Play Console, App integrity) once the app
    is on Play, since Play re-signs it.

  Fill them in, deploy the site (it then serves
  `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`
  from the same data, see `../src/config/native-app-links.ts`), and make new
  store builds. Only the `www` host is claimed: the apex redirects to it, and
  both platforms refuse a verification file behind a redirect. Until then
  links open the browser, and the app answers its own scheme
  (`bikechatt://…`).
- **An offline basemap.** The app opens and draws our own trails and
  routes offline (`../docs/guides/offline.md`), but Mapbox's terms keep its
  tiles out of our cache. An offline basemap comes with MapLibre and our own
  tiles: see "Native map" above.
- **Ride Bend artwork.** Both cities use the Bike Chatt mark, in the app and
  on the website: there is no Ride Bend logo in the repository yet.
  `../scripts/generate-native-icons.mjs` renders `assets/` from the logo
  SVGs; a Bend logo needs per-city asset folders there and in
  `app.config.ts`.
- **End-to-end tests beyond the smoke flow.** `.maestro/smoke.yaml` has not
  run yet: it needs a paid plan. Recording can only be tested on a device
  (simulators and emulators have no real GPS).
