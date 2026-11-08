import { useEffect } from 'react';

/**
 * Sets the document title and moves focus to the main region when a page mounts,
 * so screen-reader users hear that navigation happened in this single-page app.
 */
export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · ClientFlow`;
    const main = document.getElementById('main');
    // Don't steal focus from a field the user is already in (e.g. after a re-render).
    if (main && (document.activeElement === document.body || document.activeElement === null)) main.focus({ preventScroll: true });
  }, [title]);
}

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
