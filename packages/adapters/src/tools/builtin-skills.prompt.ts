import { BUILTIN_SKILL_FILES } from "@rakazo/core/node/builtin-skill-catalog";

/** Fixed URLs, so fetching one can't carry anything out of a run. */
export const RAKAZO_DOCS_URLS = [
  "https://rakazo.com/docs.md",
  "https://rakazo.com/docs/bots-and-chats.md",
  "https://rakazo.com/docs/import-an-agent.md",
  "https://rakazo.com/docs/integrations.md",
  "https://rakazo.com/docs/messaging-apps.md",
  "https://rakazo.com/docs/routines.md",
  "https://rakazo.com/docs/computer.md",
  "https://rakazo.com/docs/memory.md",
  "https://rakazo.com/docs/skills.md",
  "https://rakazo.com/docs/approvals.md",
  "https://rakazo.com/docs/groups.md",
  "https://rakazo.com/docs/voice-and-calls.md",
  "https://rakazo.com/docs/models.md",
  "https://rakazo.com/docs/spaces.md",
  "https://rakazo.com/docs/bot-secrets.md",
  "https://rakazo.com/docs/account.md",
  "https://rakazo.com/docs/desktop-app.md",
  "https://rakazo.com/docs/mobile-app.md",
  "https://rakazo.com/docs/fleet-management.md",
  "https://rakazo.com/docs/build-a-plugin.md",
  "https://rakazo.com/docs/self-host-sandbox-providers.md",
  "https://rakazo.com/docs/self-host.md",
  "https://rakazo.com/docs/self-host-configuration.md",
  "https://rakazo.com/changelog.md",
];

export const BUILTIN_AGENT_SKILLS = BUILTIN_SKILL_FILES.map(
  ({ name, description, content, files }) => ({
    name,
    description,
    content,
    files,
  }),
);
