// First: the background location task must be defined before anything else
// runs, including in a headless launch that mounts no component.
import './src/adapters/recording-task';
import { registerRootComponent } from 'expo';
import * as SplashScreen from 'expo-splash-screen';

import App from './App';

// Held until the map's first page is up (MapShell hides it), so a launch
// goes from the splash to the map without a blank WebView in between.
void SplashScreen.preventAutoHideAsync().catch(() => {});

registerRootComponent(App);
