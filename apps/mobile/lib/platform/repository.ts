import { repositoryLinks, resolveRepository } from "@rakazo/contracts";

/**
 * A mobile bundle is built once, so the repository it links to is fixed at build time by
 * `EXPO_PUBLIC_RAKAZO_REPOSITORY`. An unset or malformed setting names the default repository.
 */
export const REPOSITORY_LINKS = repositoryLinks(
  resolveRepository(process.env.EXPO_PUBLIC_RAKAZO_REPOSITORY),
);
