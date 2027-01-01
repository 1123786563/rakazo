import type { CharacterController } from "@aora-bot/engine";
import { createCharacter } from "@aora-bot/engine";
import { aoraOptions, illustratedAvatar } from "@rakazo/core/illustrated-avatar";
import { useLayoutEffect, useRef } from "react";
import type { BotAvatarProps } from "./bot-avatar.js";
import { useBotAvatarActivity } from "./bot-avatar-activity.js";

export default function IllustratedAvatar({
  avatarSet,
  color,
  identity = "",
  size = 36,
  animate,
  activity,
  status,
}: BotAvatarProps & { animate: boolean }) {
  if (avatarSet === "aora" && animate) {
    return (
      <LiveAora color={color} identity={identity} size={size} activity={activity} status={status} />
    );
  }
  const svg = illustratedAvatar(avatarSet, color, identity, animate);
  return svg ? (
    <img alt="" width={size} height={size} src={`data:image/svg+xml,${encodeURIComponent(svg)}`} />
  ) : null;
}

function LiveAora({ color, identity = "", size, activity, status }: BotAvatarProps) {
  const live = useBotAvatarActivity(identity, status);
  const host = useRef<HTMLSpanElement>(null);
  const controller = useRef<CharacterController | null>(null);
  const expression = activity ?? live;
  useLayoutEffect(() => {
    const options = aoraOptions(color, identity, expression);
    if (!host.current || !options) return;
    if (controller.current) controller.current.update(options);
    else controller.current = createCharacter(host.current, { ...options, seed: identity });
  }, [color, identity, expression]);
  useLayoutEffect(
    () => () => {
      controller.current?.destroy();
      controller.current = null;
    },
    [],
  );
  return (
    <span
      aria-hidden="true"
      ref={host}
      className="block [&>svg]:size-full"
      style={{ width: size, height: size }}
    />
  );
}
