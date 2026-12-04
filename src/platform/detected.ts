import { createNativePlatform } from './native/services';
import { detectNativeHost, isInsideNativeShell } from './native/transport';
import type { ImportedFile, PlatformServices, RecordedFixBatch } from './types';
import { createWebPlatform } from './web';

/**
 * How long a page inside the shell waits for the host to announce itself
 * before asking what it is recording. The WebView channel exists from the
 * start; the host info can land a little after the first page script on
 * Android. Bounded: an app that never announces (an incompatible protocol)
 * gets the browser's answer once this runs out.
 */
const HOST_ANNOUNCE_WAIT_MS = 2000;
const HOST_ANNOUNCE_POLL_MS = 50;

/**
 * Rendering must not select device services: Android can announce the host
 * after the first render. Keep the facade stable and choose on the first
 * device action, then retain that backend so a live watch and its cleanup
 * always belong to the same implementation.
 */
export function createDetectedPlatform(): PlatformServices {
  let selected: PlatformServices | undefined;
  let web: PlatformServices | undefined;
  let native: PlatformServices | undefined;

  // Handlers for the host's recorded fixes, held here rather than on a
  // backend: a hook that subscribes before Android announces the host would
  // otherwise be attached to the browser's no-op for good, and every fix the
  // host recorded would arrive with nobody listening.
  const fixHandlers = new Set<(batch: RecordedFixBatch) => void>();
  // Held here for the same reason, and the backend is asked only once the
  // host has had its chance to announce itself: a file that launched the
  // app is waiting for the page to take it.
  const fileHandlers = new Set<(file: ImportedFile) => void>();
  let isFileImportStarted = false;
  // The one wait for a late announcement, shared by every caller: an app
  // that never announces costs it once, not on every ride list and save.
  let announcement: Promise<void> | undefined;

  function nativeServices(
    host: NonNullable<ReturnType<typeof detectNativeHost>>,
  ): PlatformServices {
    if (!native) {
      native = createNativePlatform(host);
      native.recording.onFixes((batch) => {
        for (const handler of [...fixHandlers]) handler(batch);
      });
    }
    return native;
  }

  function available(): PlatformServices {
    if (selected) return selected;
    const host = detectNativeHost();
    if (host) return nativeServices(host);
    return (web ??= createWebPlatform());
  }

  /** The backend to ask about recordings, once the host has had its chance
   *  to announce itself. */
  async function announcedBackend(): Promise<PlatformServices> {
    if (!selected && isInsideNativeShell() && !detectNativeHost()) {
      announcement ??= waitForAnnouncement();
      await announcement;
    }
    return available();
  }

  /** Resolves once the host announces, or after HOST_ANNOUNCE_WAIT_MS. */
  async function waitForAnnouncement(): Promise<void> {
    // Bounded by HOST_ANNOUNCE_WAIT_MS.
    for (
      let waitedMs = 0;
      waitedMs < HOST_ANNOUNCE_WAIT_MS && !detectNativeHost();
      waitedMs += HOST_ANNOUNCE_POLL_MS
    ) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, HOST_ANNOUNCE_POLL_MS);
      });
    }
  }

  function select(): PlatformServices {
    return (selected ??= available());
  }

  return {
    get kind() {
      return selected?.kind ?? (detectNativeHost() ? 'native' : 'web');
    },
    geolocation: {
      isSupported: () => available().geolocation.isSupported(),
      watchPosition: (...args) => select().geolocation.watchPosition(...args),
      getCurrentPosition: (...args) =>
        select().geolocation.getCurrentPosition(...args),
    },
    positions: {
      subscribe: (...args) => select().positions.subscribe(...args),
      requestFix: (...args) => select().positions.requestFix(...args),
    },
    keepAwake: {
      isSupported: () => available().keepAwake.isSupported(),
      acquire: () => select().keepAwake.acquire(),
    },
    heading: {
      isSupported: () => available().heading.isSupported(),
      requestPermission: () => select().heading.requestPermission(),
      watchHeading: (...args) => select().heading.watchHeading(...args),
    },
    share: {
      isSupported: () => available().share.isSupported(),
      exportFile: (...args) => select().share.exportFile(...args),
      shareLink: (...args) => select().share.shareLink(...args),
    },
    // Not a device action either: a haptic prompts for nothing, so it must
    // not commit the session to a backend before the host has announced.
    haptics: {
      play: (effect) => available().haptics.play(effect),
    },
    // Asking the host what it has open is not a device action: it prompts
    // for nothing, and must run on load so a ride the host kept recording
    // while the page was gone is picked up again — after waiting for a host
    // that has not announced itself yet, or that ride would be missed.
    recording: {
      isBackgroundCapable: () => available().recording.isBackgroundCapable(),
      start: (...args) => select().recording.start(...args),
      pause: (...args) => select().recording.pause(...args),
      resume: (...args) => select().recording.resume(...args),
      stop: (...args) => select().recording.stop(...args),
      acknowledge: (...args) => select().recording.acknowledge(...args),
      sync: async () => (await announcedBackend()).recording.sync(),
      replay: (...args) => available().recording.replay(...args),
      onFixes: (handler) => {
        fixHandlers.add(handler);
        return () => {
          fixHandlers.delete(handler);
        };
      },
    },
    // Saved rides are not a device action either, and the ride list renders
    // on load: wait for the host as `sync` does, or an app that announces
    // late would show only this WebView's copy.
    rides: {
      list: async () => (await announcedBackend()).rides.list(),
      load: async (id) => (await announcedBackend()).rides.load(id),
      save: async (ride) => (await announcedBackend()).rides.save(ride),
      rename: async (id, name) =>
        (await announcedBackend()).rides.rename(id, name),
      delete: async (id) => (await announcedBackend()).rides.delete(id),
      usage: async () => (await announcedBackend()).rides.usage(),
    },
    fileImport: {
      onFile: (handler) => {
        fileHandlers.add(handler);
        if (!isFileImportStarted) {
          isFileImportStarted = true;
          void announcedBackend().then((backend) =>
            backend.fileImport.onFile((file) => {
              for (const fileHandler of [...fileHandlers]) fileHandler(file);
            }),
          );
        }
        return () => {
          fileHandlers.delete(handler);
        };
      },
    },
  };
}
