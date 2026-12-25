import { create } from 'zustand';

interface PublicHomeState {
  /** The projection is the only catalogue source right now: no callable may load the same data. */
  owned: boolean;
  /** Set once per page load. The callables stay in charge until the page is reloaded. */
  fallback: boolean;
  /** The server has confirmed the projection at least once: the first screen is complete. */
  answered: boolean;
}

/** Coordination flags only. Catalogue data stays in the existing course and booking stores. */
export const usePublicHomeStore = create<PublicHomeState>(() => ({
  owned: false,
  fallback: false,
  answered: false,
}));

export const isPublicHomeEnabled = () => import.meta.env.VITE_PUBLIC_HOME_READ_MODEL === 'true';
