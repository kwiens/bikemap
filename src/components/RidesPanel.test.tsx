/** @vitest-environment jsdom */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  cleanup,
  render as renderReact,
  screen,
  fireEvent,
  act,
} from '@testing-library/react';
import { RidesPanel } from './RidesPanel';
import { mapSelectionHarness } from '@/test/map-selection';
import { MAP_EVENTS } from '@/events';
import {
  getLayout,
  initLayout,
  setSidebarOpen,
  setRidesPanelOpen,
} from '@/hooks/useLayout';
import { resetSheetHistory } from '@/components/sheet/sheet-history';

// Mock useRideRecording hook — rebuilt each test via beforeEach
function createMockHook() {
  return {
    isRecording: false,
    isPaused: false,
    hasRecovery: false,
    isRestored: true,
    elapsedTime: 0,
    liveDistance: 0,
    liveElevationGain: 0,
    startRecording: vi.fn(),
    pauseRecording: vi.fn(),
    resumeRecording: vi.fn(),
    stopRecording: vi.fn().mockResolvedValue(null),
    recoverRide: vi.fn().mockResolvedValue(null),
    dismissRecovery: vi.fn(),
  };
}

let mockHook = createMockHook();

vi.mock('@/hooks', () => ({
  useRideRecording: () => mockHook,
}));

vi.mock('./sidebar/RideHistory', () => ({
  RideHistory: () => <div data-testid="ride-history" />,
}));

vi.mock('./styles', () => ({
  TOGGLE_BTN_CLASS: 'toggle-btn',
  TOGGLE_ICON_CLASS: 'toggle-icon',
}));

function openPanel() {
  fireEvent.click(screen.getByLabelText('Open rides panel'));
}

const selection = mapSelectionHarness();

function render(ui: React.ReactElement) {
  return renderReact(ui, { wrapper: selection.Wrapper });
}

vi.mock('@/utils/ride-storage', () => ({
  loadRide: async (id: string) => ({ id }),
}));

describe('RidesPanel', () => {
  beforeEach(() => {
    mockHook = createMockHook();
    initLayout({ sidebarOpen: true });
  });

  it('renders toggle button', () => {
    render(<RidesPanel />);
    expect(screen.getByLabelText('Open rides panel')).toBeInTheDocument();
  });

  it('opens panel on toggle click', () => {
    render(<RidesPanel />);
    openPanel();
    expect(screen.getByText('My Rides')).toBeInTheDocument();
  });

  it('shows Record a Ride button when not recording', () => {
    render(<RidesPanel />);
    openPanel();
    expect(screen.getByText('Record a Ride')).toBeInTheDocument();
  });

  it('calls startRecording when Record button clicked', () => {
    render(<RidesPanel />);
    openPanel();
    fireEvent.click(screen.getByText('Record a Ride'));
    expect(mockHook.startRecording).toHaveBeenCalled();
  });

  it('shows recording controls when recording', () => {
    mockHook.isRecording = true;
    render(<RidesPanel />);
    openPanel();
    expect(screen.getByText('Finish')).toBeInTheDocument();
    expect(screen.getByText('Pause')).toBeInTheDocument();
  });

  it('calls pauseRecording when Pause clicked', () => {
    mockHook.isRecording = true;
    render(<RidesPanel />);
    openPanel();
    fireEvent.click(screen.getByText('Pause'));
    expect(mockHook.pauseRecording).toHaveBeenCalled();
  });

  it('shows Resume when paused', () => {
    mockHook.isRecording = true;
    mockHook.isPaused = true;
    render(<RidesPanel />);
    openPanel();
    expect(screen.getByText('Resume')).toBeInTheDocument();
  });

  it('calls stopRecording when Finish clicked', async () => {
    mockHook.isRecording = true;
    render(<RidesPanel />);
    openPanel();

    await act(async () => {
      fireEvent.click(screen.getByText('Finish'));
    });

    expect(mockHook.stopRecording).toHaveBeenCalled();
  });

  it('shows recovery CTA when hasRecovery is true', () => {
    mockHook.hasRecovery = true;
    render(<RidesPanel />);
    openPanel();
    expect(screen.getByText('Unfinished ride found')).toBeInTheDocument();
    expect(screen.getByText('Save it')).toBeInTheDocument();
    expect(screen.getByText('Discard')).toBeInTheDocument();
  });

  it('calls recoverRide on Save it click', async () => {
    mockHook.hasRecovery = true;
    render(<RidesPanel />);
    openPanel();

    await act(async () => {
      fireEvent.click(screen.getByText('Save it'));
    });

    expect(mockHook.recoverRide).toHaveBeenCalled();
  });

  it('calls dismissRecovery on Discard click', () => {
    mockHook.hasRecovery = true;
    render(<RidesPanel />);
    openPanel();
    fireEvent.click(screen.getByText('Discard'));
    expect(mockHook.dismissRecovery).toHaveBeenCalled();
  });

  it('sends recovery feedback to the global toast host', async () => {
    mockHook.hasRecovery = true;
    mockHook.recoverRide = vi.fn().mockResolvedValue({ id: 'ride-1' });
    const toasts: string[] = [];
    const handler = (e: Event) =>
      toasts.push((e as CustomEvent).detail.message);
    window.addEventListener(MAP_EVENTS.TOAST, handler);

    try {
      render(<RidesPanel />);
      openPanel();
      await act(async () => {
        fireEvent.click(screen.getByText('Save it'));
      });
      expect(toasts).toEqual(['Ride recovered!']);
      // No in-panel copy: the panel can be closed while recording.
      expect(screen.queryByText('Ride recovered!')).toBeNull();
    } finally {
      window.removeEventListener(MAP_EVENTS.TOAST, handler);
    }
  });

  it('selects the saved ride after Finish and leaves the message to the recorder', async () => {
    mockHook.isRecording = true;
    mockHook.stopRecording = vi.fn().mockResolvedValue({ id: 'ride-2' });
    const toasts: string[] = [];
    const onToast = (e: Event) =>
      toasts.push((e as CustomEvent).detail.message);
    window.addEventListener(MAP_EVENTS.TOAST, onToast);

    try {
      render(<RidesPanel />);
      openPanel();
      await act(async () => {
        fireEvent.click(screen.getByText('Finish'));
      });
      expect(selection.get()).toMatchObject({ kind: 'ride', rideId: 'ride-2' });
      expect(toasts).toEqual([]);
    } finally {
      window.removeEventListener(MAP_EVENTS.TOAST, onToast);
    }
  });

  it('saves a pending unfinished ride before starting a new recording', async () => {
    mockHook.hasRecovery = true;
    const order: string[] = [];
    mockHook.recoverRide = vi.fn(async () => {
      order.push('recover');
      return { id: 'old-ride' };
    });
    mockHook.startRecording = vi.fn(() => {
      order.push('start');
    });
    render(<RidesPanel />);
    openPanel();
    await act(async () => {
      fireEvent.click(screen.getByText('Record a Ride'));
    });
    expect(order).toEqual(['recover', 'start']);
  });

  it('does not start recording when the unfinished ride cannot be saved', async () => {
    mockHook.hasRecovery = true;
    mockHook.recoverRide = vi.fn().mockRejectedValue(new Error('quota'));
    const toasts: string[] = [];
    const onToast = (e: Event) =>
      toasts.push((e as CustomEvent).detail.message);
    window.addEventListener(MAP_EVENTS.TOAST, onToast);
    try {
      render(<RidesPanel />);
      openPanel();
      await act(async () => {
        fireEvent.click(screen.getByText('Record a Ride'));
      });
      expect(mockHook.startRecording).not.toHaveBeenCalled();
      expect(toasts).toEqual([
        'Save or discard the unfinished ride before recording',
      ]);
    } finally {
      window.removeEventListener(MAP_EVENTS.TOAST, onToast);
    }
  });

  it('starts only once after repeated record taps during recovery', async () => {
    mockHook.hasRecovery = true;
    let finishRecovery!: (ride: { id: string }) => void;
    mockHook.recoverRide = vi.fn(
      () =>
        new Promise((resolve) => {
          finishRecovery = resolve;
        }),
    );
    render(<RidesPanel />);
    openPanel();
    const record = screen.getByText('Record a Ride').closest('button')!;
    fireEvent.click(record);
    fireEvent.click(record);
    expect(record).toBeDisabled();
    expect(screen.getByText('Save it')).toBeDisabled();
    expect(screen.getByText('Continue')).toBeDisabled();
    expect(screen.getByText('Discard')).toBeDisabled();
    expect(mockHook.recoverRide).toHaveBeenCalledTimes(1);
    expect(mockHook.startRecording).not.toHaveBeenCalled();
    await act(async () => finishRecovery({ id: 'old-ride' }));
    expect(mockHook.startRecording).toHaveBeenCalledTimes(1);
    expect(record).toBeEnabled();
  });

  it('keeps Record unavailable until the recorder has checked for an unfinished ride', () => {
    mockHook.isRestored = false;
    render(<RidesPanel />);
    openPanel();
    const record = screen.getByText('Record a Ride').closest('button')!;
    expect(record).toBeDisabled();
    fireEvent.click(record);
    expect(mockHook.startRecording).not.toHaveBeenCalled();
  });

  it('does not start a recording while Save it is recovering the old ride', async () => {
    mockHook.hasRecovery = true;
    let finishRecovery!: (ride: { id: string }) => void;
    mockHook.recoverRide = vi.fn(
      () =>
        new Promise((resolve) => {
          finishRecovery = resolve;
        }),
    );
    render(<RidesPanel />);
    openPanel();
    fireEvent.click(screen.getByText('Save it'));
    fireEvent.click(screen.getByText('Record a Ride'));
    expect(mockHook.recoverRide).toHaveBeenCalledTimes(1);
    expect(mockHook.startRecording).not.toHaveBeenCalled();
    await act(async () => finishRecovery({ id: 'old-ride' }));
    expect(mockHook.startRecording).not.toHaveBeenCalled();
  });

  it('dispatches RIDES_PANEL_TOGGLE on toggle', () => {
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(MAP_EVENTS.RIDES_PANEL_TOGGLE, handler);
    try {
      render(<RidesPanel />);
      openPanel();

      expect(events).toHaveLength(1);
      expect(events[0].detail.isOpen).toBe(true);
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDES_PANEL_TOGGLE, handler);
    }
  });

  it('closes (and says so) when the sidebar opens', () => {
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(MAP_EVENTS.RIDES_PANEL_TOGGLE, handler);

    try {
      render(<RidesPanel />);
      openPanel(); // opens panel, dispatches isOpen: true
      expect(screen.getByLabelText('Close rides panel')).toBeInTheDocument();

      act(() => {
        setSidebarOpen(true);
      });

      expect(screen.getByLabelText('Open rides panel')).toBeInTheDocument();
      const closeEvent = events.find((e) => e.detail.isOpen === false);
      expect(closeEvent).toBeDefined();
    } finally {
      window.removeEventListener(MAP_EVENTS.RIDES_PANEL_TOGGLE, handler);
    }
  });

  it('can open directly from another map control', () => {
    render(<RidesPanel />);
    act(() => setRidesPanelOpen(true));
    expect(screen.getByLabelText('Close rides panel')).toBeInTheDocument();
  });
});

describe('RidesPanel on a phone', () => {
  beforeEach(() => {
    mockHook = createMockHook();
    initLayout({ sidebarOpen: false });
    resetSheetHistory();
    vi.stubGlobal('innerWidth', 375);
    vi.stubGlobal('innerHeight', 812);
    vi.stubGlobal(
      'ResizeObserver',
      class ResizeObserver {
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(async () => {
    // Unmount first, so a closing sheet's own history.back() lands within
    // this test and not in the next one.
    cleanup();
    vi.unstubAllGlobals();
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
  });

  it('opens as a bottom sheet led by the record button', () => {
    render(<RidesPanel />);
    const sheet = screen.getByRole('dialog', { name: 'My rides' });
    expect(sheet).toHaveAttribute('inert');
    openPanel();
    expect(sheet).not.toHaveAttribute('inert');
    // The record control sits in the sheet's always-visible top, ahead of
    // the ride history.
    const record = screen.getByText('Record a Ride');
    const history = screen.getByTestId('ride-history');
    expect(
      record.compareDocumentPosition(history) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('closes when dismissed from the keyboard', async () => {
    render(<RidesPanel />);
    openPanel();
    const handle = screen.getByRole('button', { name: 'Collapse my rides' });
    // Half → peek → closed.
    const afterSheetReport = () =>
      act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    await afterSheetReport();
    expect(getLayout().ridesPanelOpen).toBe(true);
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    await afterSheetReport();
    expect(getLayout().ridesPanelOpen).toBe(false);
  });

  it('closes on the back button', async () => {
    render(<RidesPanel />);
    openPanel();
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    expect(getLayout().ridesPanelOpen).toBe(false);
  });
});
