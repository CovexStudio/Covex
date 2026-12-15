import { createContext, useContext } from 'react';

export const TttHallContext = createContext(null);

export function useTttHall() {
  return useContext(TttHallContext);
}
