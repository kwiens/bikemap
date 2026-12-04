// iOS: a Live Activity on the lock screen and in the Dynamic Island, through
// expo-widgets (its config plugin adds the widget extension target that
// draws it; README "Lock screen while recording").
//
// The layout below is not React Native: the `'widget'` directive makes
// babel-preset-expo turn the function into a string, which the extension
// runs in its own JavaScript runtime and draws with SwiftUI. So it may use
// only @expo/ui's SwiftUI components and modifiers and its props, nothing
// else from this file. The timer is SwiftUI's `Text(timerInterval:)`, which
// the system ticks with no updates from the app.
//
// Android uses `lock-screen-display.tsx`.

import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  fixedSize,
  font,
  foregroundStyle,
  monospacedDigit,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { requireOptionalNativeModule } from 'expo';
import type {
  LiveActivity,
  LiveActivityEnvironment,
  LiveActivityFactory,
  LiveActivityLayout,
} from 'expo-widgets';
import { AppState } from 'react-native';
import {
  LOCK_SCREEN_STALE_MS,
  rideActivityProps,
  type LockScreenDisplay,
  type RideActivityProps,
} from '../recording/lock-screen';

export const lockScreenDisplay: LockScreenDisplay = {
  show(ride, now) {
    const props = rideActivityProps(ride);
    const staleDate = new Date(now + LOCK_SCREEN_STALE_MS);
    const factory = rideActivities();
    if (!factory) return true; // nothing to do, and nothing to retry
    try {
      // One that survived a reload of the app's JavaScript.
      activity ??= factory.getInstances()[0] ?? null;
      if (!activity) {
        // ActivityKit starts an activity only for an app in the foreground
        // ('inactive' included: a permission alert is up), which is where
        // every ride starts.
        if (AppState.currentState === 'background') return false;
        activity = factory.start(props, undefined, staleDate);
        return true;
      }
      activity.update(props, staleDate).catch((error: unknown) => {
        // Ended by the rider or the system: look again next time.
        activity = null;
        warn(error);
      });
    } catch (error) {
      // The rider turned Live Activities off for the app, or the system
      // refused one. Counted as shown: the next change tries again, not
      // every fix.
      warn(error);
    }
    return true;
  },

  clear() {
    activity = null;
    const factory = rideActivities();
    if (!factory) return;
    try {
      for (const instance of factory.getInstances()) {
        instance.end('immediate').catch(warn);
      }
    } catch (error) {
      warn(error);
    }
  },
};

function RideActivity(
  props: RideActivityProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  'widget';
  const secondary = environment.isLuminanceReduced
    ? { type: 'hierarchical' as const, style: 'tertiary' as const }
    : { type: 'hierarchical' as const, style: 'secondary' as const };
  // No update for LOCK_SCREEN_STALE_MS: the app was killed (or its task
  // stopped), so nothing is recording. Stop the clock rather than let it run
  // on for hours.
  const isStale = environment.isStale === true;
  const isRunning = props.isMoving && !isStale;
  // A count-up timer from the ride's clock start; frozen text otherwise.
  // Fixed size: a timer otherwise takes all the width it is offered.
  const clock = (size: number) =>
    isRunning ? (
      <Text
        timerInterval={{
          lower: new Date(props.clockStartedAt),
          upper: new Date(props.clockStartedAt + 24 * 60 * 60 * 1000),
        }}
        countsDown={false}
        modifiers={[
          monospacedDigit(),
          font({ size, weight: 'semibold' }),
          fixedSize(),
        ]}
      />
    ) : (
      <Text
        modifiers={[
          monospacedDigit(),
          font({ size, weight: 'semibold' }),
          fixedSize(),
        ]}
      >
        {props.elapsedText}
      </Text>
    );
  const distance = (size: number) => (
    <Text modifiers={[monospacedDigit(), font({ size, weight: 'semibold' })]}>
      {props.distanceText}
    </Text>
  );
  const label = (
    <Text
      modifiers={[font({ textStyle: 'caption' }), foregroundStyle(secondary)]}
    >
      {isStale ? 'Not updating' : props.label}
    </Text>
  );

  return {
    banner: (
      <HStack modifiers={[padding({ all: 16 })]}>
        <Image systemName="bicycle" />
        <VStack alignment="leading">
          {label}
          {clock(28)}
        </VStack>
        <Spacer />
        {distance(28)}
      </HStack>
    ),
    compactLeading: <Image systemName="bicycle" />,
    compactTrailing: clock(14),
    minimal: <Image systemName="bicycle" />,
    expandedLeading: (
      <VStack alignment="leading" modifiers={[padding({ leading: 8 })]}>
        {label}
        {clock(22)}
      </VStack>
    ),
    expandedTrailing: (
      <VStack alignment="trailing" modifiers={[padding({ trailing: 8 })]}>
        <Text
          modifiers={[
            font({ textStyle: 'caption' }),
            foregroundStyle(secondary),
          ]}
        >
          Distance
        </Text>
        {distance(22)}
      </VStack>
    ),
  };
}

let activity: LiveActivity<RideActivityProps> | null = null;
let factory: LiveActivityFactory<RideActivityProps> | null | undefined;

/**
 * The Live Activity type, made on first use. Not at import: this module is
 * loaded by the location task from `index.ts`'s first import, and
 * expo-widgets throws on import in a binary without its native module (a
 * development build from before it was added), which would take the whole
 * app down at launch. Null when the module is missing.
 */
function rideActivities(): LiveActivityFactory<RideActivityProps> | null {
  if (factory !== undefined) return factory;
  factory = null;
  if (!requireOptionalNativeModule('ExpoWidgets')) return factory;
  try {
    // A synchronous import on first use, for the reason above.
    const { createLiveActivity } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('expo-widgets') as typeof import('expo-widgets');
    // The name only has to match this call; a Live Activity takes no
    // `widgets[]` entry in the plugin config.
    factory = createLiveActivity('RideActivity', RideActivity);
  } catch (error) {
    warn(error);
  }
  return factory;
}

function warn(error: unknown): void {
  console.warn('[recording] Live Activity', error);
}
