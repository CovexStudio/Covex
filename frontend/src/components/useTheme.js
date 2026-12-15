// Theme context + hook, extracted from ThemeProvider.jsx so the provider file
// only exports components (react-refresh/only-export-components). The provider
// imports ThemeContext from here; consumers import useTheme.
import { createContext, useContext } from 'react';

export const ThemeContext = createContext({ theme: 'dark', preference: 'dark', toggleTheme: () => {}, setTheme: () => {} });

export function useTheme() {
  return useContext(ThemeContext);
}
