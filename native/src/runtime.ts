// What the build knows about itself, from app.config.ts.

import Constants from 'expo-constants';

export type AppVariant = 'development' | 'preview' | 'production';

const VARIANTS: readonly AppVariant[] = [
  'development',
  'preview',
  'production',
];

function readVariant(): AppVariant {
  const variant: unknown = Constants.expoConfig?.extra?.variant;
  // Anything unrecognised is treated as a store build: the strictest setting.
  return VARIANTS.includes(variant as AppVariant)
    ? (variant as AppVariant)
    : 'production';
}

export const appVariant: AppVariant = readVariant();

export const appVersion: string = Constants.expoConfig?.version ?? '0';
