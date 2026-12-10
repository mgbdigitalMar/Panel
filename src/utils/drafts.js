// What someone was writing in a form when the session closed for inactivity (a minute) or the page
// was left. Kept in this tab only, under the person's id, and for half an hour.

const PREFIX = 'margube-draft:';
const MAX_AGE = 30 * 60 * 1000;

const keyOf = (userId, name) => `${PREFIX}${userId}:${name}`;

export function readDraft(userId, name) {
  if (!userId) return null;
  try {
    const { at, value } = JSON.parse(sessionStorage.getItem(keyOf(userId, name)) || 'null') || {};
    return value && Date.now() - at < MAX_AGE ? value : null;
  } catch {
    return null;
  }
}

/** `value` null or undefined forgets the draft. */
export function saveDraft(userId, name, value) {
  if (!userId) return;
  try {
    if (value) sessionStorage.setItem(keyOf(userId, name), JSON.stringify({ at: Date.now(), value }));
    else sessionStorage.removeItem(keyOf(userId, name));
  } catch { /* private mode or no room left: the form works the same, without a draft */ }
}

/** Signing out on purpose leaves nothing behind for whoever uses the computer next. */
export function clearDrafts() {
  try {
    Object.keys(sessionStorage).filter((key) => key.startsWith(PREFIX)).forEach((key) => sessionStorage.removeItem(key));
  } catch { /* nothing to clear */ }
}
