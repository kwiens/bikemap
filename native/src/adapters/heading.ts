import * as Location from 'expo-location';
import type { HeadingAdapter } from '../bridge/host';
import { requestForegroundLocationPermission } from './location-permission';

/**
 * The device compass. The page asks for magnetic north (it blends in GPS
 * course itself); a reading below zero means the sensor has no fix yet.
 */
export const expoHeading: HeadingAdapter = {
  // Both platforms deliver the compass through the location permission.
  requestPermission: requestForegroundLocationPermission,

  async watch(onHeading) {
    const subscription = await Location.watchHeadingAsync((heading) => {
      if (heading.magHeading >= 0) onHeading(heading.magHeading);
    });
    return () => subscription.remove();
  },
};
