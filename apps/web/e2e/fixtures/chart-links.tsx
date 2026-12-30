import { I18nProvider } from "@lingui/react";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/locale/i18n";
import { ChartBlockView } from "../../src/pages/shell/chat/message-cards";
import { messageFrame } from "../../src/pages/shell/chat/message-frame";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
const href = params.get("href") ?? "#details";
void bootstrapI18n("en").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <main className="min-h-screen bg-background px-4 py-5 text-foreground md:px-7 md:py-6">
        <div className="group/message relative hover:z-[1]">
          <div className="relative flex justify-start">
            <div
              data-testid="message-bubble-frame"
              className={messageFrame({ role: "bot", blocks: [] }, false)}
            >
              <div className="relative flex flex-col gap-2">
                <div className="flex justify-start">
                  <ChartBlockView
                    name="chart.png"
                    spec={{
                      title: "Linked chart",
                      marks: [
                        {
                          type: "dot",
                          options: {
                            x: "x",
                            y: "y",
                            href: "url",
                            fill: "currentColor",
                            r: 12,
                            tip: params.get("inspect") === "1",
                          },
                        },
                      ],
                    }}
                    data={[{ x: 1, y: 1, url: href }]}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
        <div id="details">Chart details</div>
      </main>
    </I18nProvider>,
  );
});
