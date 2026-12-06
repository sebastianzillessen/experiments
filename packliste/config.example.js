// Copy to public/config.js for local development against Supabase.
// build.sh writes the real one on deploy. Never commit real values.
//
// Same Supabase project as Salärli and the Familienplaner: one login for all
// three apps, own tables (pl_*) and roles here.
window.__APP_CONFIG = {
  url: 'https://YOUR-PROJECT.supabase.co',
  key: 'sb_publishable_YOUR_KEY'
};
