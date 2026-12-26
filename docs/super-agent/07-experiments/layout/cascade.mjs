import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Read the host sibling, never the Astryx subtree. A new document owns each cascade.
export async function cascade(page, origin, out) {
  const results = {};
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    const samples = {};
    for (const mode of ["alone", "late", "no-reset", "ordered", "frame"]) {
      await page.goto(`${origin}/?controls=${mode}`);
      const host = page.getByRole("article", { name: "样式对照" });
      await host.waitFor();
      if (mode === "frame") {
        const nested = page.frameLocator('iframe[title="独立文档"]');
        await nested.getByRole("button", { name: "核对并答复" }).waitFor();
      } else if (mode !== "alone") {
        await page.getByRole("button", { name: "主题按钮" }).waitFor();
      }
      await page.evaluate(() => document.fonts.ready);
      samples[mode] = await host.evaluate((el) => {
        const read = (node) => {
          const style = getComputedStyle(node);
          const keys = [
            "color",
            "backgroundColor",
            "fontFamily",
            "fontSize",
            "lineHeight",
            "fontWeight",
            "borderTopWidth",
            "borderRadius",
            "paddingInlineStart",
            "height",
          ];
          return Object.fromEntries(keys.map((key) => [key, style[key]]));
        };
        return {
          button: read(el.querySelector("button")),
          outline: read(el.querySelectorAll("button")[1]),
          input: read(el.querySelector("input")),
          heading: read(el.querySelector("h2")),
          paragraph: read(el.querySelector("p")),
        };
      });
      if (theme === "light" && ["late", "ordered", "alone"].includes(mode)) {
        await host.screenshot({
          path: resolve(out, `host-${mode}.png`),
          animations: "disabled",
        });
      }
    }
    results[theme] = samples;
    writeFileSync(resolve(out, "cascade.json"), `${JSON.stringify(results, null, 2)}\n`);
    const { alone, late, ordered, frame } = samples;
    assert.deepEqual(frame, alone);
    assert.notDeepEqual(ordered.heading, alone.heading);
    assert.notDeepEqual(ordered.paragraph, alone.paragraph);
    assert.equal(alone.input.borderTopWidth, "1px");
    assert.notEqual(late.input.borderTopWidth, alone.input.borderTopWidth);
    assert.notEqual(late.button.backgroundColor, alone.button.backgroundColor);
    for (const part of ["button", "outline", "input"]) {
      assert.deepEqual(ordered[part], alone[part]);
      assert.deepEqual(samples["no-reset"][part], alone[part]);
    }
    assert.notEqual(samples["no-reset"].heading.fontSize, alone.heading.fontSize);
    console.log(
      "host",
      theme,
      Object.entries(samples).map(([mode, s]) => [
        mode,
        s.input.borderTopWidth,
        s.heading.fontSize,
        s.button.backgroundColor,
      ]),
    );
  }
}
