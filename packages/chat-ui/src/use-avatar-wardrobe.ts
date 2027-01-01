import type { BotAvatarSet } from "@rakazo/contracts";
import { aoraCollection, wardrobeChoices } from "@rakazo/core/illustrated-avatar";
import { useMemo, useState } from "react";

export function useAvatarWardrobe(set: BotAvatarSet, value: string, identity = "") {
  const [browsing, browse] = useState<string>();
  const collection = set === "aora" ? (browsing ?? aoraCollection(value)) : "classic";
  const wardrobe = useMemo(
    () => wardrobeChoices(set, value, identity, collection),
    [set, value, identity, collection],
  );
  return { wardrobe, collection, browse };
}
