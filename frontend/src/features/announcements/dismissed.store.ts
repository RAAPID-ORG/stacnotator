import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface DismissedState {
  /** Announcements this browser closed. An edited announcement keeps its id and stays closed. */
  ids: number[];
  dismiss: (id: number) => void;
}

export const useDismissedAnnouncements = create<DismissedState>()(
  persist(
    (set) => ({
      ids: [],
      dismiss: (id) => set((state) => ({ ids: [...state.ids, id] })),
    }),
    { name: 'announcements-dismissed' }
  )
);
