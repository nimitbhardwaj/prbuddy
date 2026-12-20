import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** UI state that isn't server data (server data lives in TanStack Query). */
interface UiState {
  theme: 'dark' | 'light';
  diffMode: 'unified' | 'split';
  wide: boolean;
  focus: boolean;
  panelOpen: boolean;
  panelWidth: number;
  panelTab: 'ask' | 'comments';
  /** What Ask is about: `path:line` the reviewer last pointed at. */
  anchor: string | null;
  /** Open Ask thread per review id. */
  threads: Record<string, string | undefined>;
  /** Live Generate runs: review id → latest progress line. */
  generating: Record<string, string | undefined>;
  commandOpen: boolean;
  helpOpen: boolean;
  set: (patch: Partial<Omit<UiState, 'set'>>) => void;
  ask: (anchor: string | null) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      theme: 'dark',
      diffMode: 'unified',
      wide: false,
      focus: false,
      panelOpen: true,
      panelWidth: 400,
      panelTab: 'ask',
      anchor: null,
      threads: {},
      generating: {},
      commandOpen: false,
      helpOpen: false,
      set: (patch) => set(patch),
      ask: (anchor) => set({ anchor, panelOpen: true, panelTab: 'ask', focus: false }),
    }),
    {
      name: 'prbuddy-ui',
      partialize: (s) => ({
        theme: s.theme,
        diffMode: s.diffMode,
        wide: s.wide,
        panelWidth: s.panelWidth,
        panelOpen: s.panelOpen,
        threads: s.threads,
      }),
    },
  ),
);
