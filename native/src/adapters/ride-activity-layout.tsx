// The Live Activity's layout. Not React Native: the `'widget'` directive
// makes babel-preset-expo turn `RideActivity` into a string, which the widget
// extension runs in its own JavaScript runtime and draws with SwiftUI. So it
// may use only @expo/ui's SwiftUI components and modifiers and its props,
// nothing else from this file. The timer is SwiftUI's `Text(timerInterval:)`,
// which the system ticks with no updates from the app.
//
// A file of its own, loaded only on first use by `lock-screen-display.ios.tsx`:
// @expo/ui loads its native module on import, so importing it at launch would
// crash a binary built without it.

import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  fixedSize,
  font,
  foregroundStyle,
  monospacedDigit,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import type { LiveActivityEnvironment, LiveActivityLayout } from 'expo-widgets';
import type { RideActivityProps } from '../recording/lock-screen';

export function RideActivity(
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
