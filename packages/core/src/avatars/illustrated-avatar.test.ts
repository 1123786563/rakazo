import { ALL_CAST_IDS, castMember } from "@aora-bot/engine";
import { isBotAvatarValue, parseBotAvatarValue, parseWardrobe } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { botLookWithColor, newBotLookInput } from "../bots/bot-look.js";
import {
  aoraCollection,
  aoraCollections,
  aoraOptions,
  aoraPortrait,
  illustratedAvatar,
  restoredAvatarColor,
  wardrobeChoices,
} from "./illustrated-avatar.js";
import { notificationAvatarSource } from "./notification-avatar.js";
import { xiaotuoPortrait } from "./xiaotuo.js";

it("starts graphic and matte bots plain with none selected until customized", () => {
  for (const set of ["matte", "graphic"] as const) {
    expect(
      wardrobeChoices(set, "#FF781C", "bot").flatMap((g) =>
        g.items.filter((o) => o.selected).map((o) => o.item),
      ),
    ).toEqual(["none", "none"]);
  }
});

it("keeps the bot's outfit and accessory across recoloring, creation and pack changes", () => {
  const id = "bot";
  const choose = (value: string, set: "graphic" | "birds", item: string) =>
    wardrobeChoices(set, value, id)
      .flatMap((g) => g.items)
      .find((option) => option.item === item)!.value;
  const prop = choose("#FF781C", "graphic", "coffee");
  const outfit = choose(prop, "birds", "sailor");
  const value = botLookWithColor(choose(outfit, "graphic", "wizard"), "#2A92FE");
  expect(isBotAvatarValue(value)).toBe(true);
  expect(parseBotAvatarValue(value)).toEqual({ kind: "color", color: "#2A92FE" });
  expect(newBotLookInput("graphic", { color: value, id, identity: "preview" })).toEqual({
    color: value,
    id,
  });
  for (const set of ["matte", "graphic", "birds"] as const) {
    expect(
      wardrobeChoices(set, value, id).flatMap((g) =>
        g.items.filter((o) => o.selected).map((o) => o.item),
      ),
    ).toEqual(set === "birds" ? ["sailor"] : ["wizard", "coffee"]);
  }
  expect(isBotAvatarValue(value.replace("coffee", "unknown"))).toBe(false);
});
it("keeps uploaded avatars and explicit studio shapes; never embeds arbitrary input in the art", () => {
  for (const value of [
    "#FF781C::shape_2",
    "data:image/png;base64,abc",
    "#fff::wear_mail.none.<script>",
  ]) {
    expect(illustratedAvatar("graphic", value, "bot")).toBeUndefined();
    expect(wardrobeChoices("graphic", value, "bot")).toEqual([]);
    expect(restoredAvatarColor({ id: "bot", color: value, avatarSet: "graphic" })).toBe(value);
  }
});

it("restores an automatic wardrobe and imported palette color under a new bot id", () => {
  for (const avatarSet of ["birds", "graphic", "matte", "aora"]) {
    const color = restoredAvatarColor({ id: "old", color: "violet", avatarSet });
    expect(isBotAvatarValue(color)).toBe(true);
    const before = illustratedAvatar(avatarSet, "violet", "old");
    expect(before).toBeDefined();
    expect(illustratedAvatar(avatarSet, color, "new")).toEqual(before);
    expect(restoredAvatarColor({ id: "new", color, avatarSet })).toBe(color);
  }
});

it("keeps the selected Aora character across recoloring and identity changes", () => {
  const choices = wardrobeChoices("aora", "#FF781C", "first")[0]!.items;
  const cat = choices.find((choice) => choice.item === "miso")!;
  expect(illustratedAvatar("aora", cat.value, "second")).toBe(cat.art);
  const blue = botLookWithColor(cat.value, "#2A92FE");
  expect(illustratedAvatar("aora", blue, "second")).toContain('fill="#2A92FE"');
  expect(isBotAvatarValue(blue.replace("miso", "unknown"))).toBe(false);
});

it("refreshes a cached Aora face on activity changes and restores its idle expression", () => {
  const face = (activity: "idle" | "thinking" | "writing") =>
    aoraPortrait("#FF781C", "bot", activity);
  const idle = face("idle");
  expect(new Set([idle, face("thinking"), face("writing")]).size).toBe(3);
  expect(face("idle")).toBe(idle);
});

it("uses the same customized Xiaotuo in chat and notifications through activity changes", () => {
  const color = "#2A92FE::wear_coffee.wizard.pilot";
  const idle = xiaotuoPortrait(color, "idle");
  expect(
    decodeURIComponent(notificationAvatarSource({ id: "bot", color, avatarSet: "xiaotuo" })),
  ).toBe(`data:image/svg+xml,${idle}`);
  for (const activity of ["idle", "thinking", "working", "error"] as const) {
    const portrait = xiaotuoPortrait(color, activity);
    expect(portrait).toContain("#2A92FE");
    expect(portrait).not.toEqual(xiaotuoPortrait(color.replace("wizard", "none"), activity));
    expect(portrait).not.toEqual(xiaotuoPortrait(color.replace("coffee", "none"), activity));
  }
});

it("can pick every shipped Aora member, then reopen the right collection under a new identity without loading resources", () => {
  const picked = new Set<string>();
  for (const theme of aoraCollections) {
    const group = wardrobeChoices("aora", "#FF781C", "sample", theme.id)[0]!;
    expect(group.items.length).toBe(theme.cast.length);
    for (const { item, value, art } of group.items) {
      expect(parseWardrobe(value)?.wardrobe.character).toBe(item);
      const saved = newBotLookInput("aora", {
        color: botLookWithColor(value, "#2A92FE"),
        id: "new",
        identity: "new",
      }).color;
      expect(aoraCollection(saved)).toBe(theme.id);
      expect(aoraOptions(saved, "new", "working")?.shape).toBe(castMember(item)!.shape);
      expect(art).toContain("<svg");
      picked.add(item);
    }
  }
  expect(picked).toEqual(new Set(ALL_CAST_IDS));
});
