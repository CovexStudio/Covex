import { createContext, useContext } from 'react';

export const ChessHallContext = createContext(null);

export function useChessHall() {
  return useContext(ChessHallContext);
}
