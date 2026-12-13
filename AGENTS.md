# Public runtime instructions

Use this existing implementation, not a replacement converter. Read README.md, PUBLIC_RUNTIME_MANIFEST.json and the separately installed moodle-course-automation skill. Private handovers and machine manifests are intentionally not distributed; do not require them.

Run npm ci, npm run build and npx playwright install chromium. Start with the skill personal-account launcher on port 3001. Never copy credentials from another environment.

Preserve local edits. Never commit .env, credentials, cookies, storage-state, learner data or output. Use the receiving operator's own account and scope. Do not execute historical live scripts with embedded targets. Live Moodle changes require the current task's authorization and fresh before/after verification. Keep Classe Live and safrut5781 rendering separate. Do not merge independent application repositories. Respond in the user's language.
