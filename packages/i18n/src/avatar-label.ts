import { i18n } from "@lingui/core";
import type { BotAvatarSet } from "@rakazo/contracts";
import { BotAvatarSetSchema } from "@rakazo/contracts";
import { aoraCollections, aoraName } from "@rakazo/core/illustrated-avatar";
import { avatarMessage } from "./avatar-messages.js";
import { avatarSetRequest } from "./avatar-set-request.prompt.js";

export function avatarPackOptions(
  value: BotAvatarSet | undefined,
  onChange: (set: BotAvatarSet) => void,
) {
  const choices = BotAvatarSetSchema.options.map((key) => ({ key, label: avatarLabel(key) }));
  return {
    choices,
    value: value ?? "",
    label: avatarLabel(value ?? "organic"),
    select(key: string) {
      const next = choices.find((choice) => choice.key === key);
      if (next && next.key !== value) onChange(next.key);
    },
  };
}

function localName(name: { en: string; zh: string }) {
  return i18n.locale?.startsWith("zh") ? name.zh : name.en;
}
export function aoraCollectionOptions() {
  return aoraCollections.map(({ id, name }) => ({ key: id, label: localName(name) }));
}

export function avatarLabel(key: string, group?: string) {
  if (group === "character") {
    const name = aoraName(key);
    if (name) return localName(name);
  }
  return translated(avatarMessage(key, group));
}

export function wardrobeSummaryLabel(set: BotAvatarSet) {
  if (set === "aora") return avatarLabel("avatar");
  return avatarLabel(set === "birds" ? "outfit" : "accessories");
}

export function avatarRequestText() {
  return translated(avatarSetRequest);
}

function translated(message: { id: string; message: string }) {
  return i18n.locale ? i18n._(message) : message.message;
}
