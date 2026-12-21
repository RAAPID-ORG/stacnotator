import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { UPDATES } from './entries';
import { latestDate } from './unseen';

interface UpdatesState {
  /** Release day of the newest entry this browser acknowledged. */
  seenThrough: string | null;
  markSeen: () => void;
}

export const useUpdatesStore = create<UpdatesState>()(
  persist(
    (set) => ({
      seenThrough: null,
      markSeen: () => set({ seenThrough: latestDate(UPDATES) }),
    }),
    { name: 'updates-seen' }
  )
);
