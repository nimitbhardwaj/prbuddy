import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** UI state that isn't server data (server data lives in TanStack Query). */
interface UiState {
  /** 'system' follows the OS setting; a toggle that lands on the OS setting goes back to 'system'. */
  theme: 'system' | 'dark' | 'light';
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
      theme: 'system',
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
      // v0 always stored 'dark' (the old default): forget it so the OS setting applies.
      version: 1,
      migrate: (old) => ({ ...(old as object), theme: 'system' }),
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

const dark = () => window.matchMedia('(prefers-color-scheme: dark)');
const subscribe = (onChange: () => void) => {
  const mq = dark();
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
};

/** The OS colour scheme, live. */
export const useSystemTheme = (): 'dark' | 'light' =>
  useSyncExternalStore(subscribe, () => (dark().matches ? 'dark' : 'light'));

/** The theme to render, and a toggle between dark and light. */
export function useTheme() {
  const system = useSystemTheme();
  const choice = useUi((s) => s.theme);
  const set = useUi((s) => s.set);
  const theme = choice === 'system' ? system : choice;
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    set({ theme: next === system ? 'system' : next });
  };
  return { theme, toggle };
}
