/**
 * The GitHub repository a Rakazo build tracks: its docs, its releases, and the
 * `ghcr.io/<repository>/*` images its CI publishes. Server processes and the Compose files read
 * `RAKAZO_REPOSITORY`; client builds take the same setting when they are built.
 */
export const REPOSITORY_ENV = "RAKAZO_REPOSITORY";
export const DEFAULT_REPOSITORY = "1123786563/rakazo";

function isPathSegment(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(value) && value !== "." && value !== "..";
}

/**
 * A malformed setting names the default repository rather than its own text. The value reaches
 * git remotes, image references and shell scripts, where it has to stay two plain path segments.
 */
export function resolveRepository(value: string | undefined): string {
  const repository = value?.trim() ?? "";
  const segments = repository.split("/");
  return segments.length === 2 && segments.every(isPathSegment) ? repository : DEFAULT_REPOSITORY;
}

/** `https://github.com/<repository>`, with `path` appended as a path when given. */
export function githubUrl(repository: string, path = ""): string {
  return `https://github.com/${repository}${path === "" ? "" : `/${path}`}`;
}

/** Addresses inside `repository` that the web and mobile apps link to. */
export function repositoryLinks(repository: string) {
  return {
    githubUrl: githubUrl(repository),
    /** A page of the docs on the default branch. `path` starts with `docs/` and may end in an anchor. */
    docsUrl: (path: string) => githubUrl(repository, `blob/main/${path}`),
    feedbackIssueUrl: githubUrl(repository, "issues/new"),
    /** The Android APK a release publishes; a fork publishes its own. */
    androidApkUrl: githubUrl(repository, "releases/download/android/rakazo.apk"),
  };
}

/** The owner and the name of a repository `resolveRepository` accepted. */
export function repositoryOwnerName(repository: string): { owner: string; name: string } {
  const [owner, name] = repository.split("/");
  return { owner: owner ?? "", name: name ?? "" };
}
