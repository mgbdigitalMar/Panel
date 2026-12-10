import { useEffect, useState } from 'react';
import { useAuth } from '../context';
import { readDraft, saveDraft } from '../utils/drafts';

/** The draft found when the page opened, or null. Read once, so it can seed the form's state. */
export function useStoredDraft(name) {
  const { user } = useAuth();
  const [draft] = useState(() => readDraft(user?.id, name));
  return draft;
}

/** Keeps the draft up to date as the form changes; `value` null forgets it (an empty or sent form). */
export function useSaveDraft(name, value) {
  const { user } = useAuth();
  const text = value ? JSON.stringify(value) : '';
  useEffect(() => { saveDraft(user?.id, name, text ? JSON.parse(text) : null); }, [user?.id, name, text]);
}
