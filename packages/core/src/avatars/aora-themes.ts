import { castMember, installTheme, THEME_MANIFEST, themeOwning } from "@aora-bot/engine";
import { CHRISTMAS } from "@aora-bot/engine/themes/christmas";
import { EASTER } from "@aora-bot/engine/themes/easter";
import { HALLOWEEN } from "@aora-bot/engine/themes/halloween";
import { MID_AUTUMN } from "@aora-bot/engine/themes/mid-autumn";
import { SPRING_FESTIVAL } from "@aora-bot/engine/themes/spring-festival";
import { SUMMER } from "@aora-bot/engine/themes/summer";
import { VALENTINE } from "@aora-bot/engine/themes/valentine";
import { AORA_CHARACTERS, parseWardrobe } from "@rakazo/contracts";

// Static imports keep every character drawable on the first offline render, including notifications.
for (const theme of [
  HALLOWEEN,
  CHRISTMAS,
  SPRING_FESTIVAL,
  MID_AUTUMN,
  EASTER,
  SUMMER,
  VALENTINE,
]) {
  installTheme(theme);
}

export const aoraCollections = [
  { id: "classic", name: { en: "Classic", zh: "经典" }, cast: AORA_CHARACTERS },
  ...THEME_MANIFEST.map(({ id, name, cast }) => ({ id, name, cast })),
];

export function aoraCollection(value: string) {
  const id = parseWardrobe(value)?.wardrobe.character;
  return (id && themeOwning("cast", id)?.id) || "classic";
}

export function aoraMember(id: string) {
  return castMember(id);
}

export function aoraName(id: string) {
  return aoraMember(id)?.name;
}
