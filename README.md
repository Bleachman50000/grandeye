# GrandEye

GGP's internal story-intelligence prototype. A static site (no build step) backed by Supabase.

- `index.html`, `style.css`, `app.js`: the app
- `config.js`: your Supabase project URL and publishable key (public values)
- Writers open the site and enter an access key. GGP staff open `/#admin` and sign in with email and password.

## One-time Supabase setup
1. **Authentication > Sign In / Providers:** turn on **Allow anonymous sign-ins**. Writers log in with only their key.
2. **Authentication > Users > Add user:** create your admin account (email and password).
3. Make that user an admin (SQL Editor, or ask Claude to do it):
   `insert into public.admins (user_id) select id from auth.users where email = 'YOU@EXAMPLE.COM';`
4. **Authentication > URL Configuration:** set the Site URL to your GitHub Pages address.

## Deploy on GitHub Pages
Repository **Settings > Pages > Build and deployment:** Source = Deploy from a branch, Branch = `main`, folder = `/ (root)`. Never put a secret or service-role key in this repo; `config.js` holds only public values.

## Notes
- Signing in as admin and as a writer in the same browser share one session. Use separate browsers or a private window to test both.
- A writer's session is tied to their browser. Entering the key again on a new device works; reissuing a key signs out all devices using the old one.
- Revoking a writer cuts off access immediately.
- Not built yet: the deeper "Ask Eye" read (needs a server function and a stored API key), email alerts for unanswered notes, and exporting a manuscript.
