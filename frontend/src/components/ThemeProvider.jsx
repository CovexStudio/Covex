import { useEffect, useCallback, useMemo } from 'react';
import { ThemeContext } from './useTheme';

function lockDark(root) {
  root.classList.remove('light');
  if (!root.classList.contains('dark')) root.classList.add('dark');
  root.style.colorScheme = 'dark';
  root.setAttribute('data-theme', 'dark');
  root.setAttribute('data-theme-preference', 'dark');
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  themeMeta?.setAttribute('content', '#05050A');
  try { localStorage.setItem('covex-theme', 'dark'); } catch { /* private mode */ }
}

export function ThemeProvider({ children }) {
  useEffect(() => {
    const root = document.documentElement;
    lockDark(root);
    const observer = new MutationObserver(() => {
      if (root.classList.contains('light') || root.getAttribute('data-theme') !== 'dark') {
        lockDark(root);
      }
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    return () => observer.disconnect();
  }, []);

  const setTheme = useCallback(() => {}, []);
  const toggleTheme = useCallback(() => {}, []);
  const value = useMemo(
    () => ({ theme: 'dark', preference: 'dark', toggleTheme, setTheme }),
    [setTheme, toggleTheme],
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}
