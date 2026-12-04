// The bridge protocol is defined once, in the web app
// (../src/platform/native/protocol.ts), and imported here as
// `@bikemap/platform/...`. Metro only bundles files under its project root
// and watch folders, so the platform directory is added as one; its modules
// have no package imports, so nothing else from the web app resolves
// through it.

const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);
const platformDir = path.resolve(__dirname, '..', 'src', 'platform');

config.watchFolders = [...(config.watchFolders ?? []), platformDir];
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  '@bikemap/platform': platformDir,
};

module.exports = config;
