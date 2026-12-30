import type { ReactNode } from "react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { ResolvedAppearance } from "../../src/lib/preferences/ui-appearance";

// The built server forbids embedding its pages. A local frame gives the fixture
// real phone-width breakpoints without changing the application's frame policy.
export function PhonePreview({
  theme,
  children,
}: {
  theme: ResolvedAppearance;
  children: ReactNode;
}) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  return (
    <>
      <iframe
        title="Phone preview"
        srcDoc="<!doctype html><html lang='en'><head></head><body></body></html>"
        className="box-content h-full w-[390px] border-x border-border"
        onLoad={(event) => {
          const doc = event.currentTarget.contentDocument!;
          doc.documentElement.dataset.theme = theme;
          for (const style of document.querySelectorAll('link[rel="stylesheet"], style')) {
            doc.head.append(style.cloneNode(true));
          }
          setBody(doc.body);
        }}
      />
      {body && createPortal(children, body)}
    </>
  );
}
