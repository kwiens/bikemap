import * as Location from 'expo-location';

let pending: Promise<boolean> | null = null;

/**
 * Ask for "while using" location, sharing one prompt between callers.
 *
 * The first locate tap sends a watch and a single-fix request back to back,
 * and both need the permission. On iOS expo-location keeps only the most
 * recent caller of `requestForegroundPermissionsAsync` while the prompt is
 * up: the earlier promise never settles, which would leave the GPS watch
 * unstarted for the rest of the session.
 */
export function requestForegroundLocationPermission(): Promise<boolean> {
  pending ??= Location.requestForegroundPermissionsAsync()
    .then(({ status }) => status === 'granted')
    .finally(() => {
      pending = null;
    });
  return pending;
}
