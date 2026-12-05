import { createContext } from 'react';

export const DraftAccount = createContext('demo');
export const ClearDraftAfterSave = createContext<(key: string) => void>(() => undefined);
