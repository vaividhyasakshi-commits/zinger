# ZINGER WEB D — GitHub Pages + Firebase

This is the **Firebase version**. No Node.js chat server is required. The previous `server/` folder is legacy and unused; don't deploy it.

## 1. Create a Firebase project

1. Open https://console.firebase.google.com/ and create a project (Spark/free plan is sufficient for light usage within its limits).
2. Project settings > Your apps > Add app > Web. Copy the Firebase Web config values (`apiKey`, `authDomain`, `projectId`, `appId`).
3. Authentication > Sign-in method: enable **Email/Password**.
4. Authentication > Users: **add exactly two users** with two email addresses and **new, strong passwords**. Do not reuse passwords posted in a chat. Copy their UIDs.
5. Authentication > Settings > Authorized domains: add your GitHub Pages domain (e.g. `yourname.github.io`) if needed.
6. Firestore Database > Create database, then publish the rules in `firestore.rules` **after replacing ALL occurrences** of `REPLACE_HOST_UID` and `REPLACE_PARTNER_UID` with the UIDs from step 4. Never use public test-mode rules.

## 2. Local development

1. Copy `.env.example` to `.env` and fill the Firebase config, both UIDs, and both email addresses.
2. Set `VITE_BASE_PATH=/` in local `.env`.
3. Run `npm install`, then `npm run dev`.
4. Open `http://localhost:5173`.

Login screen usernames:

- `zinghost345` — corresponding to `VITE_HOST_EMAIL`, with that Firebase user's password.
- `betu` — corresponding to `VITE_PARTNER_EMAIL`, with that Firebase user's password.

Account identity is verified by Firebase, and the user UID decides the UI: host gets desktop terminal, partner gets cute mobile chat. **Do not hardcode Firebase account passwords in React or GitHub repo.**

## 3. GitHub Pages deployment

1. Push the contents of this folder to a GitHub repository (the repository root must contain `package.json` and `.github/workflows/deploy.yml`).
2. In GitHub repo > Settings > Pages > Build and deployment > Source: **GitHub Actions**.
3. In Settings > Secrets and variables > Actions > **Variables**, add all the `VITE_...` variable names from `.env.example`, with your values. These values will be included in the publicly downloadable client bundle; never put passwords or service account secrets here.
4. Set `VITE_BASE_PATH=/<YOUR_REPOSITORY_NAME>/` for a standard GitHub Pages project site. Use `/` for a custom-domain root site.
5. Push to `main` or manually run the Deploy workflow from the Actions tab.
6. Open `https://YOUR_GITHUB_USERNAME.github.io/YOUR_REPOSITORY_NAME/` on your PC and partner's phone.

No PHP/Node.js backend hosting is needed; Firebase handles the realtime data exchange.

## Message retention & privacy

- The app shows only the 200 most recent messages, and hides messages older than 24 hours in the UI. **Older messages remain in Firestore unless deleted separately.**
- If you want real backend deletion, configure Firebase's Firestore TTL feature or a trusted scheduled cleanup job; UI expiry is **not** data erasure.
- Firebase is not end-to-end encryption. Don't treat this as an unmonitorable/secret channel on managed devices.
- Firestore's rules restrict reading/writing to only the two authorized user UIDs. Rules must be published before chatting will work.

## Common issues

- `Missing or insufficient permissions`: double-check the published Firestore rules and UID values.
- `auth/invalid-credential`: email mapping or password is incorrect.
- Blank GitHub Pages page: set `VITE_BASE_PATH` to the correct repo path and redeploy.
- `auth/invalid-api-key`: the Pages build is missing a valid `VITE_FIREBASE_API_KEY`. Local `.env` is intentionally ignored by Git; add all eight client values to the repository's Actions variables and rerun the deployment. Builds now stop with the missing variable names instead of publishing a broken page. Local development still displays the login screen with a configuration notice when values are missing.
- Chat not updating: Firestore project/config/rules, internet connectivity, and browser console should be checked.

## Chat update – install over existing project
1. Back up your existing project, then extract the ZIP over its root. Keep your existing .env, public assets and .git folder. The new ZIP intentionally omits .env (existing Firebase settings stay unchanged).
2. In Firebase Console > Firestore Database > Rules, paste the complete updated firestore.rules and Publish BEFORE opening the new frontend.
3. Run npm install and npm run dev, or commit and push to main to deploy via the existing GitHub Actions workflow.
4. Refresh BOTH users' browsers. Test with both accounts on separate devices.

### What changed
- Last seen comes from active presence heartbeats; it is approximate if the browser shuts down suddenly.
- One grey tick = sent or pending; two grey ticks = recipient app received it; two blue ticks = recipient viewed it in their open conversation. Old messages may not have a new receipt until each user opens the updated app.
- Clear chat for me: each account has its own persistent server-side view cutoff. The other account's messages remain visible. This does not erase the shared Firestore records or guarantee privacy from someone with account access. Existing 24-hour UI expiry still applies.
- Video calling uses camera/mic permission and WebRTC with temporary Firestore signaling. Both users must have Zinger open; there are no push/background call notifications or call-history screens. The active signaling document is removed on normal call end/decline, with stale-session handling for abandoned calls.
- STUN-only calling may fail on restricted networks, carrier NAT, or some mobile connections. A securely provisioned TURN relay is necessary for more reliable connectivity. No TURN service or billing is configured by this update.
- The source uses existing login credentials and UI. No Firebase project settings, GitHub repo variables, or production data are changed by extracting this ZIP.

### Two-device smoke test
- Send while recipient is logged out: one tick; open recipient's app: delivery and seen receipts.
- Hide the recipient tab, send a message, then return to the conversation: check grey delivery then blue read receipts.
- Clear on one account, reload both, and send a new message: only the clearing account's previous messages disappear.
- Confirm online/last seen updates, accept/decline a video call, toggle mic/camera, and end from either side.
