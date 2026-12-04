'use client';

import { useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faDownload,
  faTrash,
  faChevronLeft,
  faPencilAlt,
  faCheck,
  faSave,
} from '@fortawesome/free-solid-svg-icons';
import type { RecordedRide } from '@/data/ride';
import { cn } from '@/lib/utils';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import { usePlatform } from '@/platform/context';
import { buildRideGpx } from '@/utils/gpx';
import { MAX_RIDE_NAME_LENGTH } from '@/platform/native/protocol';
import {
  formatDuration,
  formatDistance,
  formatSpeed,
  formatElevation,
} from '@/utils/format';
import { slugify } from '@/utils/string';

interface RideDetailProps {
  ride: RecordedRide;
  /** An imported GPX that is not in the store yet: it can be renamed and
   *  saved, but there is nothing to delete or export. */
  isImported?: boolean;
  onClose: () => void;
  onDeleted: () => void;
  onSaved?: (ride: RecordedRide) => void;
}

export function RideDetail({
  ride,
  isImported = false,
  onClose,
  onDeleted,
  onSaved,
}: RideDetailProps) {
  const [editing, setEditing] = useState(false);
  const [nameInput, setNameInput] = useState(ride.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [currentName, setCurrentName] = useState(ride.name);
  const [isSaving, setIsSaving] = useState(false);
  const { share, rides } = usePlatform();
  // From the ride itself, so a planned route keeps this view once saved: a
  // recorded ride of two or more points always has elapsed time.
  const hasTimes = ride.stats.elapsedTime > 0;

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    const saved = { ...ride, name: currentName };
    try {
      await rides.save(saved);
    } catch {
      setIsSaving(false);
      dispatchMapEvent(MAP_EVENTS.TOAST, {
        message: 'Could not save the ride',
      });
      return;
    }
    dispatchMapEvent(MAP_EVENTS.TOAST, { message: 'Saved to My Rides' });
    onSaved?.(saved);
  };

  const handleRename = () => {
    const trimmed = nameInput.trim();
    if (trimmed && trimmed !== currentName && isImported) {
      // Not stored yet: the name goes with the save.
      setCurrentName(trimmed);
    } else if (trimmed && trimmed !== currentName) {
      const previousName = currentName;
      setCurrentName(trimmed);
      rides.rename(ride.id, trimmed).catch(() => {
        setCurrentName(previousName);
        dispatchMapEvent(MAP_EVENTS.TOAST, {
          message: 'Could not rename the ride',
        });
      });
    }
    setEditing(false);
  };

  const handleExportGpx = async () => {
    const outcome = await share.exportFile({
      filename: `${slugify(currentName)}.gpx`,
      mimeType: 'application/gpx+xml',
      content: buildRideGpx({
        name: currentName,
        points: ride.points,
        // An untimed route's points carry the time it was imported, which
        // is not something the file said.
        includeTimes: hasTimes,
      }),
    });
    if (outcome === 'failed') {
      dispatchMapEvent(MAP_EVENTS.TOAST, { message: 'Could not export GPX' });
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      await rides.delete(ride.id);
    } catch {
      setConfirmDelete(false);
      dispatchMapEvent(MAP_EVENTS.TOAST, {
        message: 'Could not delete the ride',
      });
      return;
    }
    onDeleted();
  };

  const date = new Date(ride.startTime).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const time = new Date(ride.startTime).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });

  const { stats } = ride;

  return (
    <div className="p-3">
      <button
        type="button"
        className="flex items-center gap-1.5 text-[13px] text-blue-500 cursor-pointer mb-2.5 py-2 px-1 -ml-1 bg-transparent border-none hover:text-blue-600"
        onClick={onClose}
      >
        <FontAwesomeIcon icon={faChevronLeft} />
        <span>Back</span>
      </button>

      <div className="flex items-center justify-between gap-2 mb-1">
        {editing ? (
          <div className="flex items-center gap-1.5 flex-1">
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              maxLength={MAX_RIDE_NAME_LENGTH}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleRename();
                if (e.key === 'Escape') setEditing(false);
              }}
              autoFocus
              className="flex-1 text-sm font-semibold px-1.5 py-0.5 border border-gray-200 rounded outline-hidden min-w-0 focus:border-blue-500"
            />
            <IconButton onClick={handleRename} icon={faCheck} />
          </div>
        ) : (
          <div className="flex items-center gap-1.5 font-semibold text-sm flex-1 min-w-0">
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">
              {currentName}
            </span>
            <IconButton onClick={() => setEditing(true)} icon={faPencilAlt} />
          </div>
        )}
      </div>

      <div className="text-xs text-gray-500 mb-3">
        {isImported && !hasTimes
          ? 'Opened from a GPX file'
          : `${date} at ${time}`}
        {isImported && ' · not saved'}
      </div>

      {hasTimes ? (
        <div className="grid grid-cols-3 gap-2 mb-3">
          <Stat value={formatDistance(stats.distance)} label="Distance" />
          <Stat value={formatDuration(stats.elapsedTime)} label="Time" />
          <Stat value={formatSpeed(stats.avgSpeed)} label="Avg Speed" />
          {/* An imported GPX carries no speeds, so its maximum is unknown. */}
          <Stat
            value={stats.maxSpeed > 0 ? formatSpeed(stats.maxSpeed) : '—'}
            label="Max Speed"
          />
          <Stat value={formatElevation(stats.elevationGain)} label="Climbing" />
          <Stat value={formatDuration(stats.movingTime)} label="Moving" />
        </div>
      ) : (
        // A planned route has no times, so only its shape has numbers.
        <div className="grid grid-cols-3 gap-2 mb-3">
          <Stat value={formatDistance(stats.distance)} label="Distance" />
          <Stat value={formatElevation(stats.elevationGain)} label="Climbing" />
          <Stat value={formatElevation(stats.elevationLoss)} label="Descent" />
        </div>
      )}

      {isImported ? (
        <div className="flex gap-2">
          <button
            type="button"
            className="flex-1 py-1.5 px-2.5 border border-blue-500 rounded-md bg-blue-500 text-white cursor-pointer text-xs font-medium flex items-center justify-center gap-1 transition-colors hover:bg-blue-600 disabled:opacity-60"
            onClick={handleSave}
            disabled={isSaving}
          >
            <FontAwesomeIcon icon={faSave} /> Save to My Rides
          </button>
          <button
            type="button"
            className="flex-1 py-1.5 px-2.5 border border-gray-200 rounded-md bg-white cursor-pointer text-xs font-medium flex items-center justify-center gap-1 transition-colors hover:bg-gray-50"
            onClick={onClose}
            disabled={isSaving}
          >
            Discard
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            className="flex-1 py-1.5 px-2.5 border border-gray-200 rounded-md bg-white cursor-pointer text-xs font-medium flex items-center justify-center gap-1 transition-colors hover:bg-blue-50 hover:border-blue-500 hover:text-blue-600"
            onClick={handleExportGpx}
          >
            <FontAwesomeIcon icon={faDownload} /> Export GPX
          </button>
          <button
            type="button"
            className={cn(
              'flex-1 py-1.5 px-2.5 border border-gray-200 rounded-md bg-white cursor-pointer text-xs font-medium flex items-center justify-center gap-1 transition-colors',
              confirmDelete
                ? 'bg-red-500 text-white border-red-500'
                : 'hover:bg-red-100 hover:border-red-500 hover:text-red-500',
            )}
            onClick={handleDelete}
          >
            <FontAwesomeIcon icon={faTrash} />{' '}
            {confirmDelete ? 'Confirm Delete' : 'Delete'}
          </button>
        </div>
      )}
    </div>
  );
}

function IconButton({
  onClick,
  icon,
}: {
  onClick: () => void;
  icon: typeof faCheck;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="bg-transparent border-none cursor-pointer text-gray-500 p-1 text-[13px] leading-none rounded hover:text-gray-700 hover:bg-gray-100"
    >
      <FontAwesomeIcon icon={icon} />
    </button>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col items-center text-center">
      <span className="text-sm font-semibold text-gray-700">{value}</span>
      <span className="text-[11px] text-gray-500 mt-px">{label}</span>
    </div>
  );
}
