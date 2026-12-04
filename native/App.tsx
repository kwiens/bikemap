import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MapShell } from './src/MapShell';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <MapShell />
    </SafeAreaProvider>
  );
}
