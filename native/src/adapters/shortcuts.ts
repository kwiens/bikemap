// iOS quick actions, through the app's own module
// (modules/bikemap-shortcuts). Android's shortcuts are plain links to the
// app's scheme (app.config.ts) and arrive through expo-linking instead, so
// there the module is absent and these do nothing.

import { requireOptionalNativeModule, type NativeModule } from 'expo';
import { isLaunchAction } from '@bikemap/platform/native/protocol';
import { shortcutLink } from '../links';
import { site } from '../site';

type ShortcutEvents = { onShortcut: () => void };

declare class BikemapShortcutsModule extends NativeModule<ShortcutEvents> {
  takePendingShortcut(): string | null;
}

const shortcuts =
  requireOptionalNativeModule<BikemapShortcutsModule>('BikemapShortcuts');

/** The link for the quick action waiting to be handled, once. */
export function takeShortcutLink(): string | null {
  const type = shortcuts?.takePendingShortcut() ?? null;
  return isLaunchAction(type) ? shortcutLink(site.scheme, type) : null;
}

/** Called when a quick action is chosen while the app runs. */
export function onShortcut(listener: () => void): () => void {
  if (!shortcuts) return () => {};
  const subscription = shortcuts.addListener('onShortcut', listener);
  return () => subscription.remove();
}
