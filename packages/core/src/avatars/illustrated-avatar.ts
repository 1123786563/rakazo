import type { CharacterState } from "@aora-bot/engine";
import { renderStaticSvg } from "@aora-bot/engine";
import type { AvatarWardrobe, BotAvatarSet } from "@rakazo/contracts";
import {
  AORA_CHARACTERS,
  AVATAR_HATS,
  AVATAR_PROPS,
  BIRD_OUTFITS,
  isIllustratedSet,
  parseBotAvatarValue,
  parseWardrobe,
  wardrobeValue,
} from "@rakazo/contracts";
import { aoraCollection, aoraCollections, aoraMember } from "./aora-themes.js";

export {
  aoraCollection,
  aoraCollections,
  aoraName,
} from "./aora-themes.js";

import { birdArt } from "./bird-art.js";
import { resolvePersonaColorDef, shippedHash } from "./bot-avatar-colors.js";
import type { LogoAvatarActivity } from "./logo-avatar-activity.js";
import { accessories, hats, itemArt, mascotArt } from "./mascot-art.js";

export const avatarPackSamples = [
  wardrobeValue("#FF781C", { prop: "mail", hat: "none", outfit: "pilot" }),
  wardrobeValue("#1CC3B0", { prop: "coffee", hat: "sprout", outfit: "gardener" }),
  wardrobeValue("#A97EFE", { prop: "record", hat: "headphones", outfit: "dj" }),
].map((color, index) => ({ color, identity: `portrait-${index}` }));
const automaticProps = AVATAR_PROPS.filter((prop) => prop !== "none");
function avatarWardrobe(identity: string, value: string): AvatarWardrobe {
  const saved = parseWardrobe(value);
  if (saved) return saved.wardrobe;
  const seed = shippedHash(identity);
  return {
    prop: "none",
    hat: "none",
    outfit: BIRD_OUTFITS[seed % BIRD_OUTFITS.length]!,
  };
}

/** Restoring a bot assigns a new id, so pin the outfit its old id selected. */
export function restoredAvatarColor({
  id,
  color,
  avatarSet,
}: {
  id: string;
  color: string;
  avatarSet?: string | null;
}) {
  if (!isIllustratedSet(avatarSet)) return color;
  const saved = parseWardrobe(color);
  if (saved && (avatarSet !== "aora" || saved.wardrobe.character)) return color;
  const parsed = parseBotAvatarValue(color);
  if (parsed.kind !== "color") return color;
  const wardrobe = avatarWardrobe(id, color);
  if (avatarSet === "aora") wardrobe.character = aoraCharacter(wardrobe, id);
  return wardrobeValue(parsed.color, wardrobe);
}

function aoraCharacter(wardrobe: AvatarWardrobe, identity: string) {
  return wardrobe.character ?? AORA_CHARACTERS[shippedHash(identity) % AORA_CHARACTERS.length]!;
}

export function wardrobeChoices(
  set: BotAvatarSet,
  value: string,
  identity: string,
  collection?: string,
) {
  const parsed = parseBotAvatarValue(value);
  if (parsed.kind !== "color") return [];
  const wardrobe = avatarWardrobe(identity, value);
  const color = resolvePersonaColorDef(identity, parsed.color).hex;
  function group<K extends keyof AvatarWardrobe>(
    key: K,
    items: readonly Required<AvatarWardrobe>[K][],
    preview?: (item: Required<AvatarWardrobe>[K]) => string,
  ): {
    key: K;
    items: {
      item: Required<AvatarWardrobe>[keyof AvatarWardrobe];
      selected: boolean;
      value: string;
      art: string;
    }[];
  } {
    return {
      key,
      items: items.map((item) => {
        const value = wardrobeValue(color, { ...wardrobe, [key]: item });
        return {
          item,
          selected: wardrobe[key] === item,
          value,
          art: preview?.(item) ?? illustratedAvatar(set, value, identity)!,
        };
      }),
    };
  }
  if (set === "aora") {
    wardrobe.character = aoraCharacter(wardrobe, identity);
    const id = collection ?? aoraCollection(value);
    const selected = aoraCollections.find((c) => c.id === id);
    if (!selected) return [];
    return [group("character", selected.cast)];
  }
  if (set === "birds") return [group("outfit", BIRD_OUTFITS)];
  return set === "graphic" || set === "matte" || set === "xiaotuo"
    ? [
        group("hat", AVATAR_HATS, (item) => itemArt(hats[item].art, hats[item].box)),
        group("prop", ["none", ...automaticProps], (item) =>
          itemArt(accessories[item].art, "39 64 122 122"),
        ),
      ]
    : [];
}

function mix(hex: string, target: number, amount: number) {
  const full =
    hex.length === 4
      ? hex
          .slice(1)
          .split("")
          .map((v) => v + v)
          .join("")
      : hex.slice(1);
  return (
    "#" +
    full.replace(/../g, (pair) =>
      Math.round(Number.parseInt(pair, 16) * (1 - amount) + target * amount)
        .toString(16)
        .padStart(2, "0"),
    )
  );
}
const expressions = {
  idle: "happy",
  reading: "reading",
  writing: "writing",
  thinking: "thinking",
  computer: "searching",
  working: "working",
  waiting: "waiting",
  error: "confused",
} satisfies Record<LogoAvatarActivity, CharacterState>;

export function aoraOptions(value: string, identity: string, activity: LogoAvatarActivity) {
  const parsed = parseBotAvatarValue(value);
  if (parsed.kind !== "color") return;
  const id = aoraCharacter(avatarWardrobe(identity, value), identity);
  const member = aoraMember(id)!;
  const color = resolvePersonaColorDef(identity, parsed.color).hex;
  return {
    shape: member.shape,
    face: member.face,
    nose: member.nose,
    ink: { flat: color.toLowerCase() === "#ffffff" ? "#dde4ef" : color },
    eyeColor: "#191828",
    state: expressions[activity],
  };
}

// Bound the cache to one rendering per shape as colors and expressions change.
const aoraArt = new Map<string, { fill: string; state: CharacterState; svg: string }>();

export function aoraPortrait(value: string, identity: string, activity: LogoAvatarActivity) {
  const options = aoraOptions(value, identity, activity);
  if (!options) return;
  const {
    shape,
    state,
    ink: { flat: fill },
  } = options;
  const cached = aoraArt.get(shape);
  if (cached?.fill === fill && cached.state === state) return cached.svg;
  const svg = renderStaticSvg(options);
  aoraArt.set(shape, { fill, state, svg });
  return svg;
}

export function illustratedAvatar(
  set: string | undefined,
  value: string,
  identity: string,
  animate = false,
) {
  if (set === "aora") return aoraPortrait(value, identity, "idle");
  if (!isIllustratedSet(set)) return;
  const parsed = parseBotAvatarValue(value);
  if (parsed.kind !== "color") return;
  const wardrobe = avatarWardrobe(identity, value);
  const { prop, hat, outfit } = wardrobe;
  const color = resolvePersonaColorDef(identity, parsed.color).hex;
  const fill = color.toLowerCase() === "#ffffff" ? "#dde4ef" : color;
  const dark = mix(fill, 0, 0.24);
  const light = mix(fill, 255, 0.34);
  const content =
    set === "birds"
      ? birdArt(outfit, fill, dark, mix(fill, 255, 0.75))
      : mascotArt(prop, hat, set === "graphic", fill, light, dark);
  const motion = animate
    ? `<style>@media(prefers-reduced-motion:no-preference){.eyes{transform-origin:100px ${set === "birds" ? 108 : 63}px;animation:blink ${4 + (shippedHash(identity) % 24) / 10}s infinite}.body{transform-origin:100px 190px;animation:breath 2.5s ease-in-out infinite alternate}.lift{transform-origin:152px 120px;animation:lift 3s ease-in-out infinite}@keyframes lift{0%,65%,100%{transform:rotate(0)}75%,92%{transform:rotate(10deg)}83%{transform:rotate(-6deg)}}@keyframes blink{0%,92%,98%,100%{transform:scaleY(1)}95%{transform:scaleY(.06)}}@keyframes breath{to{transform:scale(1.005,.98)}}}</style>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${motion}<g class="body">${content}</g></svg>`;
}
