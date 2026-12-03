// native/ is its own package with its own ESLint (Expo's config, which needs
// ESLint 9). The root ESLint 10 would find native/eslint.config.js for those
// files and fail loading it, so each package lints its own files.
const path = require('node:path');

const NATIVE_DIR = path.join(__dirname, 'native') + path.sep;

function quote(files) {
  return files.map((file) => JSON.stringify(file)).join(' ');
}

module.exports = {
  '*.{js,jsx,ts,tsx}': (files) => {
    const nativeFiles = files.filter((file) => file.startsWith(NATIVE_DIR));
    const webFiles = files.filter((file) => !file.startsWith(NATIVE_DIR));
    const commands = [];
    if (webFiles.length > 0) {
      commands.push(
        `eslint --fix --no-warn-ignored --max-warnings 0 ${quote(webFiles)}`,
      );
    }
    if (nativeFiles.length > 0) {
      commands.push(
        `pnpm --dir native exec eslint --fix --no-warn-ignored --max-warnings 0 ${quote(nativeFiles)}`,
      );
    }
    commands.push(
      `biome format --write --no-errors-on-unmatched ${quote(files)}`,
    );
    return commands;
  },
  '*.{json,jsonc}': 'biome format --write --no-errors-on-unmatched',
};
