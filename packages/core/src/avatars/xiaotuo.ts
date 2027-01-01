import type { LogoAvatarActivity } from "./logo-avatar-activity.js";

// Only local geometry enters the SVG. Native drives motion with its shared avatar clock.
export function xiaotuoPortrait(
  activity: LogoAvatarActivity,
  celebrating = false,
  animate = false,
) {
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
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="40 8 320 320">${motion}
  <g class="body"><g transform="rotate(${curious ? 9 : 0} 200 217)">
  <path fill="#ff681a" d="M164 130H236C294 130 323 169 323 222S291 304 237 304H163C107 304 77 274 77 222S110 130 164 130Z"/>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke="#241a17">
  <path class="tick" d="M173 102L210 133Q240 90 274 66" stroke="#ff681a" stroke-width="28"/>
  <path stroke="#ffd324" stroke-width="15" d="M124 233h15M261 233h15"/>
  <path class="eyes" stroke-width="${done ? 9 : 15}" d="${eyes}"/>
  <path stroke-width="8" fill="${done ? "#241a17" : "none"}" d="${mouth}"/>
  ${done ? '<path stroke="none" fill="#ff958c" d="M187 243Q200 230 213 243Q201 262 187 243Z"/>' : ""}
  ${curious ? '<path stroke-width="6" d="M229 174q15 -5 25 7"/>' : ""}
  </g></g></g></svg>`;
}
