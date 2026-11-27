/**
 * Cloud adapter — thin wrapper over the shared backend client.
 * Safe to import offline: every helper no-ops / throws a friendly error
 * when Supabase env is missing, and `cloudReady` gates all cloud UI.
 */
import {
  configureCloud,
  isCloudEnabled,
  onAuthChange,
  signInWithGoogle,
  signInWithEmail,
  signOut,
  getSessionUser,
  listDesigns,
  discoverTopPerSite,
  listSites,
  publishDesign,
  updateDesign,
  deleteDesign,
  vote,
  installDesign,
  reportDesign,
  markFreshness,
  listUserStyles,
  upsertUserStyle,
  deleteUserStyle,
  type Design,
  type UserStyleRow,
} from '../../../backend/supabase/client';

// Vite injects import.meta.env at build time; missing keys = offline mode.
configureCloud({
  VITE_SUPABASE_URL: import.meta.env?.['VITE_SUPABASE_URL'] as string | undefined,
  VITE_SUPABASE_ANON_KEY: import.meta.env?.['VITE_SUPABASE_ANON_KEY'] as
    | string
    | undefined,
});

export const cloudReady = isCloudEnabled();

export {
  onAuthChange,
  signInWithGoogle,
  signInWithEmail,
  signOut,
  getSessionUser,
  listDesigns,
  discoverTopPerSite,
  listSites,
  publishDesign,
  updateDesign,
  deleteDesign,
  vote,
  installDesign,
  reportDesign,
  markFreshness,
  listUserStyles,
  upsertUserStyle,
  deleteUserStyle,
};
export type { Design, UserStyleRow };
