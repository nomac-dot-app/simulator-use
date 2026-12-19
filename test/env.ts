/**
 * Puts process.env back to a copy taken before, key by key. Never by assigning process.env itself: from Node 24.24 a child
 * process started without an env of its own gets the process's real environment, not the object assigned, so every later
 * change a test made was invisible to the engine it started.
 */
export function restoreEnv(saved: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
}
