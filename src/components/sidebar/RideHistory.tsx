'use client';

import { useState, useEffect, useCallback } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBicycle } from '@fortawesome/free-solid-svg-icons';
import type { RecordedRide, RideSummary } from '@/data/ride';
import { MAP_EVENTS } from '@/events';
import { useMapEvent } from '@/hooks/useMapEvent';
import { usePlatform } from '@/platform/context';
import {
  formatDistance,
  formatDurationShort,
  formatDate,
  formatBytes,
  formatElevation,
} from '@/utils/format';
import { cn } from '@/lib/utils';
import { RideDetail } from './RideDetail';

export interface RideHistoryProps {
  selectedRide: RecordedRide | null;
  /** The selected ride is an imported GPX that is not saved yet. */
  isSelectedRideImported?: boolean;
  onImportedRideSaved?: (ride: RecordedRide) => void;
  pendingRideId?: string;
  onRideDeselect: () => void;
  onRideSelect: (rideId: string) => void;
  isRecording?: boolean;
}

export function RideHistory({
  selectedRide,
  isSelectedRideImported = false,
  onImportedRideSaved,
  pendingRideId,
  onRideDeselect,
  onRideSelect,
  isRecording,
}: RideHistoryProps) {
  const [summaries, setSummaries] = useState<RideSummary[]>([]);
  const { rides } = usePlatform();

  const refreshSummaries = useCallback(() => {
    rides
      .list()
      .then(setSummaries)
      .catch(() => {});
  }, [rides]);

  useEffect(() => {
    refreshSummaries();
  }, [refreshSummaries, selectedRide]);

  // A finished recording adds a ride, and starting one may first save an
  // unfinished ride from the recovery slot; select/deselect may follow a
  // rename or delete in RideDetail.
  useMapEvent(MAP_EVENTS.RIDE_RECORDING_START, refreshSummaries);
  useMapEvent(MAP_EVENTS.RIDE_RECORDING_STOP, refreshSummaries);
  if (selectedRide) {
    return (
      <RideDetail
        key={selectedRide.id}
        ride={selectedRide}
        isImported={isSelectedRideImported}
        onSaved={onImportedRideSaved}
        onClose={onRideDeselect}
        onDeleted={onRideDeselect}
      />
    );
  }

  if (summaries.length === 0) {
    return (
      <div className="py-8 px-4 text-center text-gray-400">
        <FontAwesomeIcon
          icon={faBicycle}
          className="text-3xl mb-3 text-gray-300"
        />
        <p className="text-sm font-medium text-gray-500 mb-1">
          {isRecording ? 'Recording your ride' : 'Track your rides'}
        </p>
        <p className="text-xs leading-relaxed">
          {isRecording
            ? 'Logging your ride with GPS.'
            : 'Tap Record to start logging your ride with GPS.'}{' '}
          Rides are saved offline on your device.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {summaries.map((s) => (
        <div
          key={s.id}
          onClick={() => onRideSelect(s.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onRideSelect(s.id);
            }
          }}
          role="button"
          tabIndex={0}
          className={cn(
            'p-2 rounded cursor-pointer transition-all duration-200 border border-transparent',
            pendingRideId === s.id
              ? 'bg-app-primary/15 border-app-primary'
              : 'hover:bg-app-primary/10 hover:border-app-primary',
          )}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-4 h-4 rounded"
              style={{ backgroundColor: '#ff6b35' }}
            />
            <span className="font-medium">{s.name}</span>
          </div>
          <div className="text-xs text-gray-500 mt-1 ml-7">
            {formatDate(s.startTime)} &middot;{' '}
            {formatDistance(s.stats.distance)}
            {/* A planned route (an untimed GPX) has no duration. */}
            {s.stats.elapsedTime > 0 && (
              <> &middot; {formatDurationShort(s.stats.elapsedTime)}</>
            )}
            {s.stats.elevationGain > 0 && (
              <> &middot; &uarr;{formatElevation(s.stats.elevationGain)}</>
            )}
          </div>
        </div>
      ))}
      <StorageIndicator />
    </div>
  );
}

function StorageIndicator() {
  const [usage, setUsage] = useState<{
    usedKB: number;
    totalKB: number;
  } | null>(null);
  const { rides } = usePlatform();

  useEffect(() => {
    rides
      .usage()
      .then(setUsage)
      .catch(() => {});
  }, [rides]);

  if (!usage || usage.totalKB === 0) return null;

  const { usedKB, totalKB } = usage;
  const pct = Math.min(100, (usedKB / totalKB) * 100);

  return (
    <div className="pt-3 pb-1 text-[11px] text-gray-500">
      <div className="h-1 rounded-sm bg-gray-200 mb-1">
        <div
          className={`h-full rounded-sm transition-[width] duration-300 ${pct > 80 ? 'bg-red-500' : 'bg-blue-500'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span>
        {formatBytes(usedKB)} of {formatBytes(totalKB)} used
      </span>
    </div>
  );
}
