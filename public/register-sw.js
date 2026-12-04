// Registers the offline service worker (sw.js), on the website and inside
// the Expo app alike. Next's lazyOnload strategy can run this script after
// the load event.
//
// Skipped on local development hosts, where `next dev` rebuilds chunks
// under unchanged names that a cache-first worker would keep serving, and
// inside third-party frames (an embed), where storage is partitioned.
if (
  'serviceWorker' in navigator &&
  !isDevelopmentHost(window.location.hostname) &&
  window.self === window.top
) {
  if (document.readyState === 'complete') {
    registerServiceWorker();
  } else {
    window.addEventListener('load', registerServiceWorker, { once: true });
  }
}

function isDevelopmentHost(hostname) {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  );
}

function registerServiceWorker() {
  // This page loaded before any worker could see it. Once one controls the
  // page (the first install, or an update that took over), hand it what the
  // page already loaded so it can save the copies it needs to open offline.
  navigator.serviceWorker.addEventListener('controllerchange', sendLoadedUrls);

  navigator.serviceWorker
    // Never take the worker script from the HTTP cache: a fix to it must
    // reach the next launch.
    .register('/sw.js', { updateViaCache: 'none' })
    .catch(function (error) {
      console.error('Service worker registration failed', error);
    });
}

/** How long to keep forwarding requests that started before the takeover. */
var LATE_RESOURCE_WINDOW_MS = 60000;

function sendLoadedUrls() {
  var controller = navigator.serviceWorker.controller;
  if (!controller) return;
  var controlledAt = performance.now();
  controller.postMessage({
    type: 'bikemap:save-urls',
    page: window.location.href,
    urls: sameOriginUrls(performance.getEntriesByType('resource')),
  });

  // A request already in flight at the takeover (the map library is a large
  // chunk) went past the worker, and only appears here once it finishes.
  // Later requests go through the worker, which saves them itself.
  if (typeof PerformanceObserver !== 'function') return;
  var observer = new PerformanceObserver(function (list) {
    var late = list.getEntries().filter(function (entry) {
      return entry.startTime < controlledAt;
    });
    if (late.length === 0) return;
    controller.postMessage({
      type: 'bikemap:save-urls',
      urls: sameOriginUrls(late),
    });
  });
  observer.observe({ type: 'resource' });
  setTimeout(function () {
    observer.disconnect();
  }, LATE_RESOURCE_WINDOW_MS);
}

function sameOriginUrls(entries) {
  var prefix = window.location.origin + '/';
  var urls = [];
  entries.forEach(function (entry) {
    if (entry.name.indexOf(prefix) === 0) urls.push(entry.name);
  });
  return urls;
}
