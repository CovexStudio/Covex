import { createContext, useContext } from 'react';
export const empty={rows:[],eligible:false,status:'idle'};
export const StudioProjects=createContext(empty);
export const useStudioProjects=()=>useContext(StudioProjects);
