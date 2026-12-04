// Which WebView load failures mean "no connection" rather than a bug. Only
// these get the offline screen with its retry; the codes are the platform's
// own (NSURLError on iOS, WebViewClient.ERROR_* on Android).

const IOS_OFFLINE_CODES = new Set([
  -1009, // NSURLErrorNotConnectedToInternet
  -1001, // NSURLErrorTimedOut
  -1005, // NSURLErrorNetworkConnectionLost
  -1004, // NSURLErrorCannotConnectToHost
  -1003, // NSURLErrorCannotFindHost
  -1200, // NSURLErrorSecureConnectionFailed (captive portals)
]);

const ANDROID_OFFLINE_CODES = new Set([
  -2, // ERROR_HOST_LOOKUP
  -6, // ERROR_CONNECT
  -7, // ERROR_IO
  -8, // ERROR_TIMEOUT
]);

/**
 * How a navigation fails when the site's service worker could not answer
 * it: its network fetch failed and it had no saved copy of the page (the
 * first launch, offline). The worker rejects only then, so it means offline.
 *
 * - iOS: WebKit wraps the rejection as domain `WebKitServiceWorker`, code 0
 *   (FetchEvent::createResponseError in WebCore).
 * - Android: Chromium commits the navigation with net::ERR_FAILED
 *   (service_worker_main_resource_loader.cc), which the WebView reports as
 *   ERROR_UNKNOWN, -1 (AwWebResourceError.convertErrorCode). Nothing else
 *   the app loads is likely to fail that way; if something does, the cost
 *   is the offline wording on a screen with the same retry.
 */
const IOS_SERVICE_WORKER_ERROR_DOMAIN = 'WebKitServiceWorker';
const ANDROID_UNKNOWN_ERROR = -1;

export function isOfflineError(
  os: string,
  code: number,
  domain?: string,
): boolean {
  if (os === 'ios') {
    return (
      IOS_OFFLINE_CODES.has(code) || domain === IOS_SERVICE_WORKER_ERROR_DOMAIN
    );
  }
  return ANDROID_OFFLINE_CODES.has(code) || code === ANDROID_UNKNOWN_ERROR;
}

/**
 * iOS reports a navigation the app itself cancelled (an external link sent
 * to the browser, a reload that superseded a load) as error -999. It is not
 * a failure and must not replace the map with an error screen.
 */
export function isCancelledLoad(os: string, code: number): boolean {
  return os === 'ios' && code === -999;
}
