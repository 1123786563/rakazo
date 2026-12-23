import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPOSITORY,
  githubUrl,
  repositoryLinks,
  repositoryOwnerName,
  resolveRepository,
} from "./repository.js";

describe("resolveRepository", () => {
  it("names the configured repository", () => {
    expect(resolveRepository("someone/rakazo")).toBe("someone/rakazo");
    expect(resolveRepository("  someone/rakazo\n")).toBe("someone/rakazo");
  });

  it("falls back to the default for anything that is not two plain path segments", () => {
    for (const value of [
      undefined,
      "",
      "rakazo",
      "a/b/c",
      "../rakazo",
      "./rakazo",
      "a/..",
      "a b/c",
    ]) {
      expect(resolveRepository(value)).toBe(DEFAULT_REPOSITORY);
    }
  });

  it("builds GitHub addresses from the repository", () => {
    expect(githubUrl("someone/rakazo")).toBe("https://github.com/someone/rakazo");
    expect(githubUrl("someone/rakazo", "issues/new")).toBe(
      "https://github.com/someone/rakazo/issues/new",
    );
    expect(repositoryOwnerName("someone/rakazo")).toEqual({ owner: "someone", name: "rakazo" });
  });

  it("links every address the apps open to the same repository", () => {
    const links = repositoryLinks("someone/rakazo");
    expect(links.docsUrl("docs/self-host.md")).toBe(
      "https://github.com/someone/rakazo/blob/main/docs/self-host.md",
    );
    expect(links.feedbackIssueUrl).toBe("https://github.com/someone/rakazo/issues/new");
    expect(links.androidApkUrl).toBe(
      "https://github.com/someone/rakazo/releases/download/android/rakazo.apk",
    );
  });
});
