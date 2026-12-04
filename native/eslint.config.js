// Expo's lint rules (React, React Hooks, import resolution for React
// Native). The repository root's ESLint ignores native/; this is the app's.
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'ios/*', 'android/*', '.expo/*'],
  },
]);
