import { createContext, useContext } from 'react';

export const DraftAccount = createContext('demo');
export const ClearDraftAfterSave = createContext<(key: string) => void>(() => undefined);

export function useAccountDraftKey(key: string) {
  const account = useContext(DraftAccount);
  return account === 'demo' ? key : `${account}:${key}`;
}
