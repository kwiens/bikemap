# Embedding the map in a native shell (Expo / React Native WebView)

The public map runs unchanged inside a React Native `WebView`. What changes is
where device capabilities come from: in the browser the map uses
`navigator.geolocation`, the Screen Wake Lock API and `deviceorientation`;
inside the shell it asks the host for the same things over a small JSON
protocol, so the host can record rides with the screen off, and use
`expo-keep-awake` and the device compass. Each capability is opt-in. A host that only provides location
leaves the others on their web implementations.

The page side lives in `src/platform/native/`. The protocol's single source of
truth is [`src/platform/native/protocol.ts`](../../src/platform/native/protocol.ts);
this guide restates it for the native implementer. **Change them together.**
The host is the Expo app in [`native/`](../../native/README.md): its
`src/bridge/host.ts` answers these messages and imports `protocol.ts` directly,
so the two sides are type-checked against each other. After changing the
protocol run `pnpm check` in `native/` as well. Version 1 is provisional until
that app has been exercised on real devices. Once native builds ship,
incompatible protocol changes must increment `PROTOCOL_VERSION`.

## 1. Supply host metadata before the first device action

Use `injectedJavaScriptObject` on the WebView:

```tsx
<WebView
  source={{ uri: 'https://www.bikechatt.com/' }}
  injectedJavaScriptObject={{
    bikemap: {
      protocolVersion: 1,
      capabilities: {
        geolocation: true, keepAwake: true, heading: true, share: true,
        backgroundRecording: true, rides: true, haptics: true,
        fileImport: true,
      },
    },
  }}
  onMessage={handleMessage}
/>
```

The page reads `window.ReactNativeWebView.injectedObjectJson()` and validates
its `bikemap` member. [React Native WebView recommends this over early script
injection on Android](https://github.com/react-native-webview/react-native-webview/blob/master/docs/Reference.md#injectedjavascriptbeforecontentloaded),
where `injectedJavaScriptBeforeContentLoaded` is not fully reliable.
Older hosts may still inject `window.__bikemapNative = { protocolVersion: 1,
capabilities: ... }`.

`usePlatform()` returns a stable facade. Rendering and capability checks do not
commit to browser services: metadata arriving after the first render is read
again when the rider first uses a device service. That first action selects the
backend for the session, keeping the marker, recorder and their cleanup on one
shared stream. Supply metadata before enabling device actions. If a host loads
after an actual browser watch or recording has begun, reload the page after
preserving the ride; the facade deliberately does not switch a live session to
a different backend.

`share` is optional (defaults to off). Without it the page keeps blob downloads
and clipboard sharing, so provide it for a complete WebView integration.
`backgroundRecording` is optional too (defaults to off): without it the page
records a ride from its own position watch, as in a browser, and nothing is
recorded while the page cannot run. `rides` is optional as well: without it
saved rides stay in the WebView's IndexedDB, as in a browser. So is
`haptics`: without it the page plays none. `fileImport` (optional, off
by default) says the host hands the page files the rider opened with the
app or shared to it; without it nothing arrives.

All five were added to version 1 after its first hosts, as optional capabilities
and new message types only (as was `page/ready`, which needs no capability), so old apps and new pages (and the reverse) keep
working with each other: a page only sends `recording/*` to a host that
claims the capability, a host that does not know a command drops it, and a
page drops events it does not know. That is the rule for any later addition;
changing the meaning of an existing message needs a new `PROTOCOL_VERSION`.
An incompatible protocol uses browser services. Presence of the WebView channel
suppresses installation prompts and service-worker registration even before
metadata arrives or when the host uses an incompatible protocol.

### Safe areas

A host may draw the WebView edge to edge, under the status bar, the notch and
the navigation bar or home indicator, as the Expo app does on both platforms.
The page keeps its controls clear of those through four CSS custom
properties, `--safe-top`, `--safe-right`, `--safe-bottom` and `--safe-left`
(`src/app/(frontend)/globals.css`). Components use these, never
`env(safe-area-inset-*)` directly.

- **`data-edge-to-edge` on `<html>`** tells the page it is under the bars.
  Without it (a browser, an installed PWA, a host that insets its WebView)
  only `--safe-top` is non-zero, exactly as `env(safe-area-inset-top)`
  reports it, so the browser layout is the one it always was. With it, all
  four sides apply.
- **`--native-safe-area-inset-<side>`** on `<html>`, in CSS pixels, is the
  host's own measurement. Each `--safe-*` is the larger of it and `env()`.
  WKWebView reports `env()` itself, so the iOS host sets only the attribute.
  Android WebView reports `env()` from version 136 for a fullscreen WebView
  and from 144 for any WebView ([Chromium's notes](https://chromium.googlesource.com/chromium/src/+/main/android_webview/docs/insets.md));
  older ones report zero, so the Android host sets all four. Where both are
  present they describe the same bars, and `max()` never adds them.
- The host sets both at document start and again whenever the insets
  change (rotation, a navigation-bar mode change, the keyboard), without a
  reload. `native/src/bridge/safe-area.ts` builds the script.
- **The keyboard** is the host's job on Android: under edge-to-edge,
  `adjustResize` no longer shrinks the window, and WebView before 139 does not
  shrink its viewport either. The Expo app ends the WebView above the
  keyboard and reports a bottom inset of 0 while it is open.

## 2. Channel

**Page → host**: the page calls `window.ReactNativeWebView.postMessage(json)`.
Receive it with the `WebView`'s `onMessage` prop.

**Host → page**: deliver a JSON string by injecting a call to the function the
page installs on the same global:

```js
webViewRef.current.injectJavaScript(
  `window.__bikemapNative.receive(${JSON.stringify(JSON.stringify(event))}); true;`,
);
```

The page also accepts `message` events on `window` and `document` (how
`postMessage` from the host arrives on iOS and Android respectively), so either
delivery works.

Every message has `source: "bikemap"` and `v: 1`. The page ignores anything on
the channel without them, so the host may share it with other traffic. It also
checks each event's payload (a fix needs finite `lng`, `lat`, `accuracy` and
`timestamp`; an error needs one of the three codes; a heading needs a number)
and drops anything malformed rather than letting it reach the map or a ride.

The host must release a page's watches and screen hold when the WebView loads
a new document, and must not mistake a history change for one. The WebView's
`onLoadStart` is not that signal: on Android it also fires for every
`history.pushState` / `replaceState`, which the page does whenever a rider
selects a trail, and on iOS for same-document hash navigations. The Expo app
injects a script that announces each document once
(`native/src/bridge/document-start.ts`).

Compare the page's origin, not a URL prefix, before accepting a command, and
load the origin production answers on after redirects: the apex domains
redirect to `www.`, and a host that trusts only the one it was configured
with will treat its own site as foreign.

A `message` event that was posted by another *window* (an iframe on the page)
is ignored: the host's deliveries arrive with no `event.source`, a frame's
never do. Prefer `receive()`, which cannot be reached from a frame at all.

## 3. Messages

### Geolocation

The page keeps **one** watch open at a time (both the location marker and the
ride recorder read from a shared stream), but each watch carries a `watchId`
and the host must honour it.

| Page → host | Meaning |
|---|---|
| `{ type: "geolocation/watch", watchId, options }` | Start streaming fixes. `options`: `{ highAccuracy?, maximumAgeMs?, timeoutMs? }`. This is a foreground position subscription. It is shared with the map marker and does not indicate that a ride is being recorded; see the background-recording requirements below. |
| `{ type: "geolocation/clearWatch", watchId }` | Stop that watch. |
| `{ type: "geolocation/getCurrent", requestId, options }` | One fix, not part of any watch. Used for a cached coarse fix on a cold start (`highAccuracy: false, maximumAgeMs: 60000`) and as a nudge after returning from the background. Treat `options.timeoutMs` as the GPS budget; the page waits that long plus 2 s for the bridge (10 s when no timeout is given) before giving up. |

| Host → page | Meaning |
|---|---|
| `{ type: "geolocation/fix", watchId, fix }` | A fix for an open watch. |
| `{ type: "geolocation/error", watchId, error }` | An error on an open watch. `permission-denied` ends the watch and any ride recording. `unavailable` ends them only if the watch has not produced a fix yet (no provider); after a fix it means the signal was lost, the page keeps recording and expects the watch to carry on, so report a lost signal as `unavailable` and keep the watch running. `timeout` is ignored. |
| `{ type: "geolocation/current", requestId, fix }` | Answer to `getCurrent`. |
| `{ type: "geolocation/currentError", requestId, error }` | Failed answer to `getCurrent`. |

`fix` is:

```ts
{
  lng: number; lat: number;
  accuracy: number;              // metres, horizontal
  altitude: number | null;       // metres
  altitudeAccuracy: number | null;
  speed: number | null;          // m/s
  heading: number | null;        // degrees clockwise from north
  timestamp: number;             // Unix ms
}
```

`error` is `{ code: "permission-denied" | "unavailable" | "timeout", message: string }`.

`expo-location` maps directly: `coords.longitude/latitude/accuracy/altitude/
altitudeAccuracy/speed/heading` and `timestamp`. Send `null`, not the
platform's placeholder, for values the device doesn't have: iOS reports `-1`,
and Android reports an altitude of `0` with a vertical accuracy of `0`
(`native/src/adapters/location-fix.ts`). On iOS, never have two
`requestForegroundPermissionsAsync()` calls in flight: only the last one
settles, and the page's first locate tap sends a watch and a single-fix
request together.

### Page ready

| Page → host | Meaning |
|---|---|
| `{ type: "page/ready" }` | The page's first screen is drawn. On the map page that is after Mapbox's `load` (style and first tiles rendered) and the curated layers are added, or once the "map unavailable" screen is up; on a page with no map, once it has mounted. Sent once per document. No reply. |

Unlike every other command it is sent to any shell, before any device action
and whether or not the host info is compatible, so a host can hold its splash
screen until the map is drawn instead of lifting it on the WebView's
`onLoadEnd`, which fires over the page's grey "Loading map…" placeholder. A
host that does so needs a timeout of its own: a load that fails sends nothing,
and a page saved offline by an older site never learned to send it. The Expo
app waits at most `SPLASH_TIMEOUT_MS`, and lifts the splash at once over its
own error screen.

### Haptics

Only for a host claiming `haptics`.

| Page → host | Meaning |
|---|---|
| `{ type: "haptics/play", effect }` | Play a short haptic. `effect` says why, and the host picks how it feels: `"selection"` (the rider tapped a route or trail, on the map or in the sidebar; never a deep link or a trail detected under a moving rider), `"success"` (a finished ride was saved), `"warning"` (GPS was lost mid-ride: once per loss of signal, or when a ride that had fixes ends because location stopped). No reply; a host drops an effect it does not know. |

The Expo app plays `selection` as a light impact, `success` and `warning` as
the matching notification feedback on iOS, and as `CONTEXT_CLICK`, `CONFIRM`
and `REJECT` system haptic feedback on Android 11+; below Android 11, which
lacks the last two, success and warning use the vibrator
(`native/src/adapters/haptic-pattern.ts`). Haptics only play while the page
is running: nothing buzzes for a signal lost while a ride records in the
background.

### Keep awake

| Page → host | Meaning |
|---|---|
| `{ type: "keepAwake/acquire" }` | Keep the screen on. The page counts its own holders and sends this once, when the first appears. |
| `{ type: "keepAwake/release" }` | The last holder let go. |

Pairs with `activateKeepAwakeAsync()` / `deactivateKeepAwake()` from
`expo-keep-awake`. There is no reply.

### Heading (compass)

| Page → host | Meaning |
|---|---|
| `{ type: "heading/requestPermission", requestId }` | Ask for whatever permission the compass needs. Always sent before the first `heading/watch`, from a user tap. |
| `{ type: "heading/watch" }` | Start streaming headings. Sent once, when the first page-side watcher appears. |
| `{ type: "heading/clearWatch" }` | Stop streaming. |

| Host → page | Meaning |
|---|---|
| `{ type: "heading/permission", requestId, granted }` | Answer. If none arrives within 10 s the page treats it as denied. |
| `{ type: "heading/reading", headingDegrees }` | A magnetic heading, 0–360 clockwise from north. The page smooths it and blends in GPS course at speed, so send raw readings at the sensor's rate. |

Pairs with `Location.watchHeadingAsync` (`magHeading`) from `expo-location`.

### Share

| Page → host | Meaning |
|---|---|
| `{ type: "share/file", requestId, filename, mimeType, content }` | Offer a generated file (a GPX track, text content) through the share sheet. Write it to the cache directory with `expo-file-system` and hand it to `expo-sharing`. |
| `{ type: "share/link", requestId, url }` | Share a link to what is on screen (a trail or route deep link). |

| Host → page | Meaning |
|---|---|
| `{ type: "share/result", requestId, ok }` | The sheet closed. `ok: false` when sharing failed (the file could not be written, the sheet could not be shown); the page then shows "Could not export GPX" / "Could not share link". A sheet the rider dismissed is `ok: true`: neither platform reliably tells a dismissal from a completed share, and backing out is not an error to report. There is no page-side timeout: a sheet stays open as long as the rider likes, so always answer. |

### Ride recording

Only for a host claiming `backgroundRecording`. These messages, not
`geolocation/watch`, say that a ride is being recorded: the location marker
holds a watch too, before a ride and after it ends.

| Page → host | Meaning |
|---|---|
| `{ type: "recording/start", requestId, recordingId, startedAt }` | The rider pressed Record (or continued a recovered ride). `recordingId` is a page-generated UUID (at most 64 characters), `startedAt` Unix ms. The host asks for "while using" location (never "Always"; see "Lifecycle" below), then starts its background task, and answers with `recording/state`. A start for the recording already open is answered without asking again; a different one replaces it, unless it is `interrupted` and not yet collected: then the new ride is answered `foreground` and the old one waits for the next page load. |
| `{ type: "recording/pause", recordingId, at }` / `{ type: "recording/resume", recordingId, at }` | Manual pause boundaries, Unix ms. The host stores no fix whose own timestamp falls inside a pause. Auto-pause stays the page's: it is derived from the fixes' speeds. |
| `{ type: "recording/stop", recordingId }` | The ride ended (saved, too short, or abandoned after a failure). Sent only once the page holds every point it needs. The host stops its task and deletes what it stored. |
| `{ type: "recording/ack", recordingId, throughSeq }` | The page has saved (IndexedDB checkpoint) every fix through `throughSeq`. The host may drop them. |
| `{ type: "recording/sync", requestId }` | What recording does the host have open? Sent once on load. Record stays unavailable until it is answered, so a new ride never overwrites the checkpoint of one still to be adopted or collected. |
| `{ type: "recording/replay", requestId, recordingId, afterSeq }` | Send every stored fix after `afterSeq`, then `recording/replayed`. |

| Host → page | Meaning |
|---|---|
| `{ type: "recording/state", requestId, recording }` | Answers `start` and `sync`. `recording` is null when none is open (or a start was cancelled), else `{ recordingId, status, mode, startedAt, lastSeq, ackedSeq, pauses, isTruncated }`: `status` is `recording`, `paused` or `interrupted` (the app was killed and the host no longer records it), `mode` is `background` or `foreground`, `pauses` is a list of `{ startedAt, endedAt }` with `endedAt` null while a pause lasts. |
| `{ type: "recording/fixes", recordingId, firstSeq, afterSeq?, fixes }` | Consecutive stored fixes: `fixes[i]` has sequence number `firstSeq + i`. Each keeps its original `timestamp`. At most 500 per message. `afterSeq` is the number the batch follows on from: the host holds no fix numbered between it and `firstSeq` (a garbled journal line, or fixes already acknowledged). Without it, the page treats any skipped number as lost in delivery. |
| `{ type: "recording/replayed", requestId, recordingId, throughSeq, isOpen }` | A replay is complete: every fix through `throughSeq` was sent before this message. `isOpen: false` when the host no longer has the recording. |

**Modes.** `background`: the host's stored fixes are the ride; the page keeps
its watch for the marker but takes no points from it. `foreground`:
location was refused or the task would not start, so the page records from
its own watch exactly as in a browser (with location refused, that watch
fails too and the ride ends), and the "gap in track" warning applies. The
page records from its watch from the first fix while the host is still asking
for permission, and drops any host fix not newer than the last point it has.

**One authority.** The host's journal is the authority for an open
background recording: its status, its pause boundaries and its fixes. Fixes
are numbered from 1 per recording, never reused, and written to disk before
anyone is told about them. The host drops repeats and out-of-order fixes by
timestamp, fixes inside a manual pause, and anything past its bound (100,000
unacknowledged fixes, about 27 hours; it then sets `isTruncated` and stops
the task, because nobody is collecting them).

**Delivery.** While the app is in the foreground the host streams new fixes
as they are stored. In the background it streams nothing (a suspended
WebView would queue every call) and sends the backlog when the app returns.
The page applies a fix once per sequence number, and only in order: a batch
must follow on from the last number the page applied, directly or across
numbers its `afterSeq` says the host does not have. Any other batch means
one was lost in delivery, and the page asks for a `replay` from the last
number it applied. A replay may start later than asked when the host has
already dropped acknowledged fixes; its first batch's `afterSeq` says so.
Batches that skip numbers while a replay is running wait for it: the live
ones are in the replay too. Once the replay answers, the page applies those
that now follow on; if a number up to `throughSeq` is still missing, it
replays again (up to three times in all) and otherwise leaves the rest on
the host. Every ten seconds the page saves a checkpoint that records the
last sequence number it applied, then acknowledges that number, so an
acknowledged fix is always on disk on one side or the other, and a fix that
never arrived is never acknowledged.

**Lifecycle.** A recording outlives the page and the host's WebView: a
reload or a killed web process does not end it, only `recording/stop` does.
On load the page sends `recording/sync`. If the host has a recording open,
the page adopts it: it restores the checkpoint when the ids match, takes
up the host's finished manual pauses (paused time the checkpoint does not
hold yet, and a track break at each, by fix timestamp), replays from that
checkpoint's sequence number, and only then applies a manual pause still
open (the replay may carry fixes from before it). Finish replays once more
before saving, then stops the host. A Finish whose replay the host never
answers stops nothing: the ride carries on and Finish can be tried again.
A ride that ends on a GPS failure stops the host only once its checkpoint
is saved.

The app asks only for "while using" location. A ride started in the
foreground keeps its updates with the screen off through the `location`
background mode (iOS, with the location indicator) and a location
foreground service (Android, with a notification), but nothing relaunches
an app the OS has killed. So a killed app ends the ride: on the next launch
the host finds the recording open with its task not running, marks it
`interrupted` and does not restart it (that would join two rides across the
gap). The task may be running anyway, because expo-task-manager re-registers
tasks at launch; a recording an earlier process opened that has stored
nothing for five minutes outside a pause is treated as ended all the same,
and fixes from after the gap are not stored. The page collects it instead: it replays the stored fixes into its
in-progress record, saves that, stops the host, and shows its usual crash
recovery ("Continue" / "Save it"). If the host cannot answer, or the save
fails, the host keeps its copy for the next load. A recording whose task is
still running at launch (the process, or Android's foreground service,
outlived the screen) carries on as before.

### Imported files

Only for a host claiming `fileImport`. A GPX the rider opens with the app
(Android "Open with", an iOS document) or shares to it (Android's share
sheet) is read by the host and handed to the page, which shows it as an
unsaved ride. The page asks for files; the host never pushes one, so a file
that launched the app simply waits for the page to load.

| Page → host | Meaning |
|---|---|
| `{ type: "import/take", requestId }` | Hand over the oldest waiting file. Sent once something on the page listens (`fileImport.onFile`), and after every `import/ready`. |

| Host → page | Meaning |
|---|---|
| `{ type: "import/ready" }` | A file is waiting. Carries nothing: a page that is not listening loses nothing. |
| `{ type: "import/file", requestId, file }` | `file` is `{ name, data }` with the bytes in base64, or null when nothing is waiting (another take had it). |
| `{ type: "import/failed", requestId, name, reason }` | A file the host would not or could not read: `too-large` or `unreadable`. The bytes never cross the bridge. |

**Bounds.** A file is at most `MAX_IMPORT_BYTES` (5 MiB). The host checks
the size the provider reports before reading, then reads at most one byte
past the bound (a provider can under-report), so an oversized file is never
read into memory. Names are display only, at most 200 characters, with
control and direction-override characters removed. The page decoder
(`parseIncomingFile`) checks the base64's shape and length again.

**The host holds files until a page takes them**, across page reloads, at
most four (the oldest is dropped). Each take hands one over and forgets it;
if more are waiting the host follows the answer with `import/ready`.

**Never trusted.** The page parses the bytes with `parseGpx`
(`src/utils/gpx.ts`): XML only, a `<gpx>` root and no DTD; points with a
latitude or longitude off the globe are dropped; elevations outside
−500…9000 m and times before 1990 or after tomorrow are ignored; times are
kept only if every point has one and they never run backwards. A track past
50,000 points is thinned evenly across its whole length, keeping each
segment's last point when the budget allows and always the track's last.
Fewer than two usable points is "no track".

**An import is a ride, unsaved.** `rideFromImportedFile`
(`src/utils/gpx-import.ts`) builds a `RecordedRide` in memory, and the
selection store shows it like a saved ride (`isImported: true`): the line on
the map, its stats in My Rides, its climb in the elevation pane. "Save to My
Rides" stores it through `rides/save` like any other ride; "Discard" drops
it. A ride rather than a kind of its own because the rider's question is the
same ("show me this track, keep it if I want it"), and every view, the
store, the GPX export and the host's validation already speak `RecordedRide`.
A planned route with no times keeps its distance and climbing and has a
duration of zero (every point carries the import time). It is shown by its
shape (distance, climbing, descent) and exported without times, before and
after it is saved: both follow from `elapsedTime` being 0, not from where
the ride came from. A timed track's moving time counts every interval in
which it covered ground, in full, rather than the recorder's 30 s cap per
interval, which would make a once-a-minute log look twice as fast. A file
with no elevations takes them from the cached terrain tiles where they
cover it.
While a ride is recording, a file is turned away with a toast: the map is
showing the recording.

### Launch actions

The app's home-screen shortcuts open the map with `?action=record` or
`?action=trails-near-me` (in the Expo app, the links
`bikechatt:///?action=…`). The page acts on the parameter once and removes
it from the address (`src/utils/launch-action.ts`), and only inside the
native shell: a link on the web never starts a recording. `record` takes the
Record button's own path once the recorder has checked for a ride to adopt
or recover, so a ride the host is still recording is not started over;
`trails-near-me` opens the trails list and switches on follow-me as the
locate button's first tap does. Both ask for location as those controls do,
and on a phone both close the sidebar, which would otherwise cover the map
the rider asked to see.

### Saved rides

Only for a host claiming `rides`. The host becomes the store of record for
the rider's saved rides; the WebView's IndexedDB keeps a mirror of every ride
(a fallback when the host does not answer, and the source of the one-time
copy described below). Without the capability, an older app build, the page
keeps rides in IndexedDB only, and the first build that claims it copies them
all up. The in-progress checkpoint stays in IndexedDB either way: a
background recording's durable copy is the host's journal.

A ride is `{ id, name, startTime, endTime, points, stats, bounds }` as in
`RecordedRide` (`src/platform/types.ts`); a summary is
`{ id, name, startTime, stats }`. Ids are at most 64 characters (UUIDs
today), names at most 200, a ride at most 250,000 points; `stats` are all
finite numbers. Both sides validate with `parseRide` / `parseRideSummary`
from `protocol.ts`.

| Page → host | Meaning |
|---|---|
| `{ type: "rides/list", requestId }` | Every ride the host holds, and the ids it has deleted. |
| `{ type: "rides/load", requestId, rideId }` | One whole ride. |
| `{ type: "rides/save", requestId, ride, ifAbsent? }` | Store a ride, replacing one with the same id. With `ifAbsent: true` keep the host's copy if it has one (the page sets it when copying up from IndexedDB, so a stale mirror never overwrites a rename). Saving a deleted id forgets the tombstone; with `ifAbsent` a tombstone counts as the ride being there, so a mirror copy never brings back a deleted ride. |
| `{ type: "rides/rename", requestId, rideId, name }` | Rename a stored ride. |
| `{ type: "rides/delete", requestId, rideId }` | Delete a ride and record its id as deleted, even when the host never had it: the page may hold a copy it has not sent. |

| Host → page | Meaning |
|---|---|
| `{ type: "rides/listed", requestId, rides, deletedIds }` | Summaries, newest first, and the tombstones (at most 5,000, oldest dropped). |
| `{ type: "rides/loaded", requestId, ride }` | `ride` is null when the host has no such ride. |
| `{ type: "rides/result", requestId, ok, error? }` | Answers `save`, `rename` and `delete`. `error` is `not-found` (rename of a ride the host lacks), `invalid` (the ride, id or name failed validation) or `storage` (the write failed). A host that cannot serve a `list` or `load` may answer it this way too, and the page reads it as no answer. |

**Every request is answered once.** The page waits 10 s for a list, 15 s for
a load and 30 s for a write before treating the host as absent.

**Reconciliation, which is also the migration.** Every list compares the
host's answer with the mirror, one ride at a time:

- A ride in the mirror that the host neither has nor deleted is copied up with
  `ifAbsent`. These are rides saved before the app could hold them, rides
  saved while the host failed, and rides the host lost.
- A ride the host deleted is removed from the mirror.
- A name that differs is replaced by the host's.

The list shown is the host's rides plus any that have not been copied up yet.
The list does not wait for the copy: it runs behind it, one ride at a time,
and stops at the first failure. Saves, renames and deletes take turns with
it, so a copy in flight never overwrites a rename, and a ride deleted in
this session is never copied up again. Nothing leaves IndexedDB because it
was copied, so a copy interrupted by a
reload, a killed app or a failing host simply continues at the next list. A
ride the host answers `invalid` is not sent again in that page session.

**Writes.** A save goes to the host first, then to the mirror. If the host
fails or does not answer, the ride is kept in the mirror alone and copied up
at the next list. The save rejects only when neither side could store it, and
then the recorder keeps its recovery copy. A rename or delete that the host
failed rejects and leaves the mirror alone, and the page tells the rider. A
rename of a ride not yet copied up (`not-found`) renames the mirror's copy. A
load asks the host, falls back to the mirror, and caches in the mirror a ride
it lacked.

**Host storage.** The Expo app keeps one file per ride and an
`index.json` of summaries and tombstones in `Documents/rides` (iOS) or
`files/rides` (Android), via `expo-file-system`
(`native/src/adapters/ride-files.ts` over the pure `native/src/rides/store.ts`).
A ride file stores the track as whole-number deltas in 1e-7°, 1 cm and 1 ms
units (`native/src/rides/ride-file.ts`), about a seventh of the plain JSON. A
ride loaded from the host therefore matches the page's copy to the
centimetre, not to the last bit.
Each write goes to a temporary file that is then moved into place. Opening the
store makes the index agree with the directory:

- it finishes a move a crash cut short: the move deletes its target before
  renaming on both platforms, so a lone temporary file is the complete copy;
- it adopts a ride file written just before a crash;
- it deletes a tombstoned leftover;
- it drops an entry whose file is gone;
- it rebuilds a missing or unparseable index from the ride files, which
  loses only the tombstones. An index that cannot be read (an I/O error)
  fails the open instead, and the next operation tries again.

These directories are in the rider's device backups on purpose; see
`native/README.md`, "Saved rides".

## 4. Foreground-only host sketch

```tsx
import { WebView } from 'react-native-webview';
import * as Location from 'expo-location';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

const hostInfo = {
  bikemap: {
    protocolVersion: 1,
    capabilities: { geolocation: true, keepAwake: true, heading: true },
  },
};

// <WebView injectedJavaScriptObject={hostInfo} onMessage={...} />

function send(ref, event) {
  const json = JSON.stringify({ source: 'bikemap', v: 1, ...event });
  ref.current?.injectJavaScript(
    `window.__bikemapNative.receive(${JSON.stringify(json)}); true;`,
  );
}

// onMessage={(e) => handle(webViewRef, subscriptions, JSON.parse(e.nativeEvent.data))}
async function handle(ref, subs, msg) {
  if (msg.source !== 'bikemap' || msg.v !== 1) return;
  switch (msg.type) {
    case 'geolocation/watch': {
      const pending: { subscription: Location.LocationSubscription | null } = { subscription: null };
      subs.set(msg.watchId, pending);
      const permission = await Location.requestForegroundPermissionsAsync();
      if (subs.get(msg.watchId) !== pending) break;
      if (permission.status !== 'granted') {
        subs.delete(msg.watchId);
        send(ref, { type: 'geolocation/error', watchId: msg.watchId,
          error: { code: 'permission-denied', message: 'Location permission denied' } });
        break;
      }
      try {
        const subscription = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation },
          (p) => {
            if (subs.get(msg.watchId) === pending) {
              send(ref, { type: 'geolocation/fix', watchId: msg.watchId, fix: toFix(p) });
            }
          },
        );
        // A clearWatch may arrive while permission/GPS startup is pending.
        if (subs.get(msg.watchId) !== pending) subscription.remove();
        else pending.subscription = subscription;
      } catch {
        if (subs.get(msg.watchId) !== pending) break;
        subs.delete(msg.watchId);
        send(ref, { type: 'geolocation/error', watchId: msg.watchId,
          error: { code: 'unavailable', message: 'Could not start location' } });
      }
      break;
    }
    case 'geolocation/clearWatch':
      subs.get(msg.watchId)?.subscription?.remove(); subs.delete(msg.watchId);
      break;
    case 'keepAwake/acquire': await activateKeepAwakeAsync('bikemap'); break;
    case 'keepAwake/release': deactivateKeepAwake('bikemap'); break;
    // getCurrent, heading/* and share/* follow the same pattern.
  }
}
```

This sketch only demonstrates the foreground protocol; the real host is
`native/src/bridge/host.ts`, with the Expo modules behind
`native/src/adapters/`.

### Background recording

[`watchPositionAsync` is foreground-only](https://docs.expo.dev/versions/latest/sdk/location/#locationwatchpositionasyncoptions-callback-errorhandler).
The Expo app records with the screen off through a separate path, described
in "Ride recording" above: a location task defined at module scope
(`native/src/adapters/recording-task.ts`, imported first from `index.ts`:
TaskManager delivers only to tasks defined at load), started with
`startLocationUpdatesAsync` under "while using" permission and an Android
foreground-service notification (`native/src/adapters/background-location.ts`). It stores fixes in a journal
of two files in the document directory (`native/src/adapters/journal-files.ts`
over the pure `native/src/recording/journal.ts`), and
`native/src/recording/controller.ts` answers the `recording/*` messages. This
needs a development build, not Expo Go.

## 5. Testing the page side without a device

In Chrome DevTools on the public site, before using any device service, define
both globals. A first render without them no longer locks in browser services:

```js
window.ReactNativeWebView = { postMessage: (m) => console.log('→ host', m) };
window.__bikemapNative = {
  protocolVersion: 1,
  capabilities: { geolocation: true, keepAwake: true, heading: true },
};
```

Tap the locate button and watch `geolocation/watch` go out; then feed a fix:

```js
window.__bikemapNative.receive(JSON.stringify({
  source: 'bikemap', v: 1, type: 'geolocation/fix', watchId: 1,
  fix: { lng: -85.31, lat: 35.05, accuracy: 5, altitude: 200,
         altitudeAccuracy: 5, speed: 3, heading: 90, timestamp: Date.now() },
}));
```

The unit tests in `src/platform/native/*.test.ts` cover the protocol, the
transport and each service against a fake transport.

## 6. What the page does not do

- It never requests location, keep-awake or the compass on load; only on the
  locate button, Record, or the compass mode tap. The one exception is a ride
  the host is still recording: the page resumes it on load (its permissions
  were granted when it started).
- It does not send a hello/handshake. Validated injected metadata is the
  announcement; service selection happens on the first device action. The
  `recording/sync` on load is a query that prompts for nothing, and
  `page/ready` is a one-way notice that selects nothing.
- It does not ask the host for anything offline. The site's own service
  worker answers from saved copies (`docs/guides/offline.md`); on iOS that
  needs the host's `WKAppBoundDomains` and `limitsNavigationsToAppBoundDomains`.
- In a browser, or with a host that lacks `rides`, rides are stored in the
  WebView's IndexedDB; with `rides` the host stores them and IndexedDB keeps a
  mirror. Settings use cookies. While a ride is recorded in the background,
  the host's journal holds the fixes the page has not yet saved.
