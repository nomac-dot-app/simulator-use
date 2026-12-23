/**
 * The paths of this Mac a tool's answer names, as the tool wrote them. On NoMac's phone host (SIMULATOR_USE_HOSTED) the
 * customer reads none of them (src/hosted.ts): each is found in the answer by this exact text, never by guessing where
 * a path ends, since a folder's name can have spaces (a project's build folder is named after it: "My Demo App-<hash>").
 * Elsewhere they are the answer's own words and nothing reads this list.
 */
const KEEP = 500;
const named = new Set<string>();

/** path, noted as one an answer names. */
export function hostPath(path: string): string {
  if (path.startsWith("/") && path.length > 1) {
    named.delete(path);
    named.add(path);
    while (named.size > KEEP) named.delete(named.values().next().value!);
  }
  return path;
}

/** The paths answers named, the longest first. */
export const namedPaths = (): string[] => [...named].sort((a, b) => b.length - a.length);
