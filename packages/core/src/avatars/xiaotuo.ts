import type { AvatarWardrobe } from "@rakazo/contracts";
import { parseBotAvatarValue, parseWardrobe, XIAOTUO_ORANGE } from "@rakazo/contracts";
import { ellipse, group, pair } from "./avatar-svg.js";
import { contrastRatio, resolvePersonaColorDef } from "./bot-avatar-colors.js";
import type { LogoAvatarActivity } from "./logo-avatar-activity.js";
import { accessories, hats } from "./mascot-art.js";

// Anchor the shared 200-unit wardrobe to the forehead, ears and hands of this wider face.
const placement: Record<AvatarWardrobe["hat"], string> = {
  none: "",
  headphones: "translate(28 62) scale(1.72 1.47)",
  sprout: "translate(146 75) scale(1.36)",
  flower: "translate(75 67) scale(1.4)",
  wizard: "translate(50 35) scale(1.5)",
  rain: "translate(46 39) scale(1.54)",
  beanie: "translate(38 35) scale(1.62)",
};

function heldItem(prop: AvatarWardrobe["prop"], fill: string) {
  if (prop === "none") return "";
  const { art, palmX, angle } = accessories[prop];
  const hands = pair(
    ellipse(
      palmX + 6,
      138,
      16,
      14,
      fill,
      'stroke="#241a17" stroke-opacity=".14" stroke-width="2"',
    ) + ellipse(palmX + 6, 133, 12, 8, "white", 'opacity=".21"'),
  );
  return group(`translate(100 177) rotate(${angle} 100 125)`, art + hands);
}

// Only local geometry enters the SVG. Native drives motion with its shared avatar clock.
export function xiaotuoPortrait(
  value: string,
  activity: LogoAvatarActivity,
  celebrating = false,
  animate = false,
) {
  const parsed = parseBotAvatarValue(value);
  const color =
    parsed.kind === "color" ? resolvePersonaColorDef("preview", parsed.color).hex : XIAOTUO_ORANGE;
  const antenna = contrastRatio(color, "#fff") < 1.2 ? "#bcc3cf" : color;
  const ink = contrastRatio(color, "#241a17") < 3 ? "#ffffff" : "#241a17";
  const cheek = contrastRatio(color, "#ffd324") < 1.45 ? "#ff8580" : "#ffd324";
  const { hat = "none", prop = "none" } = parseWardrobe(value)?.wardrobe ?? {};
  const head = hat === "none" ? "" : group(placement[hat], hats[hat].art);
  const cap = hat === "wizard" || hat === "rain" || hat === "beanie";
  const tick = cap
    ? "M179 109l15 13 29 -26"
    : hat === "headphones"
      ? "M163 96l27 27 55 -64"
      : "M173 102L210 133Q240 90 274 66";
  const idle = activity === "idle";
  const done = idle && celebrating;
  const resting = idle && !done && animate;
  const curious = activity === "thinking" || activity === "waiting" || activity === "reading";
  const working = !idle && !curious && activity !== "error";
  const eyes = done ? "M146 207q14 -27 29 0M225 207q14 -27 29 0" : "M161 196v17M239 196v17";
  const mouth = done
    ? "M179 225Q200 221 221 225C218 264 182 264 179 225Z"
    : curious
      ? "M196 232a4 5 0 1 0 8 0a4 5 0 1 0 -8 0"
      : activity === "error"
        ? "M185 237Q200 220 215 237"
        : working
          ? "M191 231h18"
          : "M185 228Q200 247 215 228";
  const motion = animate
    ? `<style>@media(prefers-reduced-motion:no-preference){
    .body{transform-origin:200px 300px;animation:${done ? "jump .55s ease-in-out 2" : working ? "bounce .65s ease-in-out infinite" : "breathe 3s ease-in-out infinite"}}
    .tick{transform-origin:210px 133px;animation:sway ${working ? ".65" : "3"}s ease-in-out infinite alternate}
    .eyes{transform-origin:200px 204px;animation:${resting ? "rest 12s" : "blink 4s"} infinite}
    @keyframes rest{0%,24%,30%,53%,60%,83%,100%{transform:scaleY(1)}27%,56%,86%,97%{transform:scaleY(.13)}}
    @keyframes blink{0%,90%,97%,100%{transform:scaleY(1)}94%{transform:scaleY(.12)}}
    @keyframes sway{to{transform:rotate(-9deg)}}
    @keyframes breathe{50%{transform:scale(1.025,.96)}}
    @keyframes bounce{50%{transform:translateY(-9px) rotate(3deg)}}
    @keyframes jump{50%{transform:translateY(-20px) rotate(-5deg)}}
  }</style>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${prop === "none" ? "40 8 320 320" : "20 6 360 360"}">${motion}
  <g class="body"><g transform="rotate(${curious ? 9 : 0} 200 217)">
  <path fill="${color}" stroke="#241a17" stroke-opacity=".09" stroke-width="3" d="M164 130H236C294 130 323 169 323 222S291 304 237 304H163C107 304 77 274 77 222S110 130 164 130Z"/>
  ${head}
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke="${ink}">
  <path class="${cap ? "patch" : "tick"}" d="${tick}" stroke="${cap ? "#fff" : antenna}" stroke-width="${cap ? 10 : 28}"/>
  <path stroke="${cheek}" stroke-width="15" d="M124 233h15M261 233h15"/>
  <path class="eyes" stroke-width="${done ? 9 : 15}" d="${eyes}"/>
  <path stroke-width="8" fill="${done ? "#241a17" : "none"}" d="${mouth}"/>
  ${done ? '<path stroke="none" fill="#ff958c" d="M187 243Q200 230 213 243Q201 262 187 243Z"/>' : ""}
  ${curious ? '<path stroke-width="6" d="M229 174q15 -5 25 7"/>' : ""}
  </g>${heldItem(prop, color)}</g></g></svg>`;
}
