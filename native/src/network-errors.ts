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

export function isOfflineError(os: string, code: number): boolean {
  return os === 'ios'
    ? IOS_OFFLINE_CODES.has(code)
    : ANDROID_OFFLINE_CODES.has(code);
}

/**
 * iOS reports a navigation the app itself cancelled (an external link sent
 * to the browser, a reload that superseded a load) as error -999. It is not
 * a failure and must not replace the map with an error screen.
 */
export function isCancelledLoad(os: string, code: number): boolean {
  return os === 'ios' && code === -999;
}
