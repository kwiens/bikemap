// First: the background location task must be defined before anything else
// runs, including in a headless launch that mounts no component.
import './src/adapters/recording-task';
import { registerRootComponent } from 'expo';
import * as SplashScreen from 'expo-splash-screen';

import App from './App';

// Held until the page says its map is drawn (`page/ready`; MapShell hides
// it, with a timeout), so a launch goes from the splash to the map without a
// blank WebView or the page's grey placeholder in between.
void SplashScreen.preventAutoHideAsync().catch(() => {});

registerRootComponent(App);
