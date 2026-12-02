import { create } from 'zustand';

/** Title bar elements that AppShell portals its voice and layout controls into. */
interface TitleBarSlots {
  layout: HTMLElement | null;
  menu: HTMLElement | null;
  voice: HTMLElement | null;
  setLayout: (el: HTMLElement | null) => void;
  setMenu: (el: HTMLElement | null) => void;
  setVoice: (el: HTMLElement | null) => void;
}

export const useTitleBarSlots = create<TitleBarSlots>((set) => ({
  layout: null,
  menu: null,
  voice: null,
  setLayout: (layout) => set({ layout }),
  setMenu: (menu) => set({ menu }),
  setVoice: (voice) => set({ voice }),
}));
