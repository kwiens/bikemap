'use client';

import { useState, useEffect, useRef } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faBicycle,
  faMountain,
  faRoute,
  faMapMarkerAlt,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons';
import { cn } from '@/lib/utils';
import { siteConfig } from '@/config/site.config';
import { MAP_EVENTS, dispatchMapEvent } from '@/events';
import { getSetting, setSetting, type RideStyle } from '@/utils/settings';

const features: {
  icon: IconDefinition;
  bg: string;
  title: string;
  desc: string;
}[] = [
  {
    icon: faRoute,
    bg: 'bg-blue-600',
    title: 'Plan Fun Routes',
    desc: 'Scenic loops and local rides',
  },
  {
    icon: faBicycle,
    bg: 'bg-emerald-600',
    title: 'Find Safe Paths',
    desc: 'Low-traffic greenways & bike trails',
  },
  {
    icon: faMapMarkerAlt,
    bg: 'bg-violet-600',
    title: 'Grab a Bike',
    desc: 'Shared rentals around town',
  },
];

const choices: {
  style: RideStyle;
  icon: IconDefinition;
  bg: string;
  label: string;
  desc: string;
}[] = [
  {
    style: 'casual',
    icon: faBicycle,
    bg: 'bg-blue-600',
    label: 'Casual',
    desc: 'Scenic loops & greenways',
  },
  {
    style: 'mountain',
    icon: faMountain,
    bg: 'bg-emerald-600',
    label: 'Mountain',
    desc: 'Singletrack trails & adventures',
  },
];

const STORAGE_KEY = `${siteConfig.storageKeyPrefix}-welcome-dismissed`;

export function getRideStyle(): RideStyle | null {
  return getSetting('rideStyle') ?? null;
}

export function WelcomeModal() {
  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    try {
      setVisible(!getRideStyle() && !localStorage.getItem(STORAGE_KEY));
    } catch {
      setVisible(!getRideStyle());
    }
    return () => window.clearTimeout(closeTimer.current);
  }, []);

  const choose = (style: RideStyle) => {
    if (closeTimer.current !== undefined) return;
    try {
      localStorage.setItem(STORAGE_KEY, '1');
    } catch {
      // The choice still applies in this session.
    }
    setSetting('rideStyle', style);
    dispatchMapEvent(MAP_EVENTS.RIDE_STYLE_CHOSEN, { style });
    setExiting(true);
    closeTimer.current = window.setTimeout(() => {
      setVisible(false);
    }, 400);
  };

  if (!visible) return null;

  return (
    <div
      className={cn(
        // --safe-top applies in a browser too, so the app alone adds it here.
        'fixed inset-0 z-3000 flex items-center justify-center bg-black/60 backdrop-blur-xs pt-10 pr-[calc(1.25rem+var(--safe-right))] pb-[calc(2.5rem+var(--safe-bottom))] pl-[calc(1.25rem+var(--safe-left))] [[data-edge-to-edge]_&]:pt-[calc(2.5rem+var(--safe-top))]',
        exiting ? 'animate-welcome-fade-out' : 'animate-welcome-fade-in',
      )}
    >
      <div
        className={cn(
          'bg-white rounded-3xl w-full max-w-[400px] px-7 pt-7 pb-6 text-center shadow-[0_24px_48px_rgba(0,0,0,0.25)] animate-welcome-slide-up',
          exiting && 'animate-welcome-slide-down',
        )}
      >
        <div className="mb-5">
          <span className="inline-flex items-center justify-center w-[60px] h-[60px] rounded-full bg-app-primary text-app-secondary text-[28px] mb-3">
            <FontAwesomeIcon icon={faBicycle} />
          </span>
          <h1 className="text-[28px] font-bold text-app-secondary mb-1 tracking-tight">
            {siteConfig.name}
          </h1>
          <p className="text-[15px] text-gray-500 font-normal">
            {siteConfig.tagline}
          </p>
        </div>

        <div className="flex flex-col gap-3 mb-5 text-left">
          {features.map((f) => (
            <div key={f.title} className="flex items-center gap-4">
              <div
                className={cn(
                  'shrink-0 w-10 h-10 rounded-xl flex items-center justify-center text-white text-lg',
                  f.bg,
                )}
              >
                <FontAwesomeIcon icon={f.icon} />
              </div>
              <div className="flex flex-col gap-0.5">
                <strong className="text-base font-semibold text-app-secondary">
                  {f.title}
                </strong>
                <span className="text-sm text-gray-500 leading-snug">
                  {f.desc}
                </span>
              </div>
            </div>
          ))}
        </div>

        <p className="text-[15px] font-semibold text-app-secondary mb-3">
          How do you want to ride?
        </p>

        <div className="flex gap-3">
          {choices.map((c) => (
            <button
              key={c.style}
              type="button"
              className="flex-1 flex flex-col items-center gap-2 py-4 px-3 border-2 border-gray-200 rounded-2xl bg-white cursor-pointer transition-all duration-150 hover:border-app-primary hover:shadow-[0_4px_12px_rgba(0,0,0,0.08)] active:scale-[0.97] active:border-app-primary"
              onClick={() => choose(c.style)}
              disabled={exiting}
            >
              <span
                className={cn(
                  'inline-flex items-center justify-center w-12 h-12 rounded-full text-white text-xl',
                  c.bg,
                )}
              >
                <FontAwesomeIcon icon={c.icon} />
              </span>
              <strong className="text-lg font-bold text-app-secondary">
                {c.label}
              </strong>
              <span className="text-[13px] text-gray-500 leading-snug">
                {c.desc}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
