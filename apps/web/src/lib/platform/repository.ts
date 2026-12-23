import { repositoryLinks, resolveRepository } from "@rakazo/contracts";

/**
 * The web bundle is built once, so the repository it links to is fixed at build time by
 * `RAKAZO_REPOSITORY`. An unset or malformed setting names the default repository.
 */
export const REPOSITORY_LINKS = repositoryLinks(
  resolveRepository(import.meta.env.RAKAZO_REPOSITORY),
);
