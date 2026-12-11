// Git hook environments (pre-push, pre-commit) export GIT_DIR,
// GIT_INDEX_FILE, GIT_QUARANTINE_PATH and friends pointing at the
// caller's repo. Gates that inspect a --root tree must resolve git
// against that root - inheriting hook variables would silently read
// the caller's repository instead (or commit fixture history into it).
export function gitEnv(env = process.env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (key.startsWith('GIT_')) delete clean[key];
  }
  return clean;
}
