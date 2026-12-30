import { parse } from "shell-quote";
import { workspaceArchive } from "../../storage/workspace-archive.test-support.js";
import type { desktopCommandResponder } from "../screens/linux-desktop.test-support.js";
import { simpleCommand } from "../screens/linux-desktop.test-support.js";
import type { CommandResult } from "./remote-desktop-sandbox.js";
import { findEntryRecord } from "./workspace-shell.test-support.js";

const WORKSPACE = "/home/user/rakazo-home/";

/**
 * Answers the export's archive script over a fake's in-memory files: one part holding every
 * workspace file, written beside the archive path the script names.
 */
export function fakeWorkspaceArchive(
  command: string,
  files: Map<string, { content: Uint8Array; mode: number }>,
): CommandResult | undefined {
  const archive = /archive=(\/tmp\/rakazo-workspace-export-[\w-]+)/.exec(command)?.[1];
  if (!archive) return undefined;
  const workspace = [...files]
    .filter(([path]) => path.startsWith(WORKSPACE))
    .map(
      ([path, file]) =>
        [
          path.slice(WORKSPACE.length),
          { content: file.content, executable: (file.mode & 0o100) !== 0 },
        ] as const,
    );
  files.set(`${archive}.part.0000`, { content: workspaceArchive(workspace), mode: 0o600 });
  return { exitCode: 0, stdout: "1\n", stderr: "" };
}

interface FakeSession {
  files: Map<string, { content: Uint8Array; mode: number }>;
  respond: ReturnType<typeof desktopCommandResponder>;
}

export function remoteDesktopShell(
  session: FakeSession,
  command: string,
  env: Record<string, string>,
) {
  const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
  const desktop = session.respond(command) ?? fakeWorkspaceArchive(command, session.files);
  if (desktop) return desktop;
  const parsed = parse(command, (name) => env[name] ?? "");
  const argv = parsed.filter((token): token is string => typeof token === "string");
  if (argv[0] === "rm") {
    for (const path of argv.slice(2)) session.files.delete(path);
    return ok();
  }
  if (argv[0] === "mkdir") return ok();
  if (argv[0] === "chmod") {
    for (const path of argv.slice(3)) {
      const file = session.files.get(path);
      if (file) file.mode = argv[1] === "700" ? 0o700 : 0o600;
    }
    return ok();
  }
  if (argv[0] === "stat") {
    const file = session.files.get(argv.at(-1)!);
    if (!file) return { exitCode: 1, stdout: "", stderr: "stat: No such file or directory\n" };
    return ok(`${file.content.byteLength} ${file.mode.toString(8)}\n`);
  }
  if (argv[0] === "find") return ok(listing(session, argv[1]!));
  // Scripts with shell operators are setup the emulator has no state for.
  if (argv.length !== parsed.length || argv[0] === "bash") return ok();
  const { exitCode = 0, stdout = "" } = simpleCommand(argv, env);
  return { exitCode, stdout, stderr: "" };
}

/** `find -printf FIND_ENTRY_FORMAT` over the emulated files, directories implied by their paths. */
function listing(session: FakeSession, directory: string): string {
  const entries = new Map<string, string>();
  for (const [path, file] of session.files) {
    if (!path.startsWith(`${directory}/`)) continue;
    const [name, ...rest] = path.slice(directory.length + 1).split("/");
    entries.set(
      name!,
      rest.length
        ? findEntryRecord("d", 4096, "755", name!)
        : findEntryRecord("f", file.content.byteLength, file.mode, name!),
    );
  }
  return [...entries.values()].join("");
}
