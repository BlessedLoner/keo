import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { keoVoice, voiceChosen, type KeoVoiceId } from '../../src/shared/voices';

/** The voice Keo talks in on this phone. Until the user picks one, the first call asks. */
const KEY = 'keo.voice';
let stored: string | null = null;
let loaded = false;
const listeners = new Set<() => void>();
const loading = SecureStore.getItemAsync(KEY)
  .then((v) => {
    if (!loaded) stored = v;
  })
  .catch(() => undefined)
  .finally(() => {
    loaded = true;
    for (const l of listeners) l();
  });

export const currentVoice = () => keoVoice(stored);
/** Whether the first call still has to ask. */
export async function mustChooseVoice(): Promise<boolean> {
  await loading;
  return !voiceChosen(stored);
}

export async function chooseVoice(id: KeoVoiceId): Promise<void> {
  loaded = true;
  stored = id;
  for (const l of listeners) l();
  await SecureStore.setItemAsync(KEY, id).catch(() => undefined);
}

export function useVoice() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    currentVoice,
    currentVoice,
  );
}
