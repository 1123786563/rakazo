import { expect, it } from "vitest";
import { sessionCookieHeader } from "../../index.js";

type SessionView = { thread: string; run: string; user: string };

/** Two authorization reads describe the same delegation only when all three fields match. */
function assertSessions(views: readonly SessionView[]): void {
  const [first, ...others] = views;
  if (!first) throw new Error("no authorization read to compare");
  for (const other of others) {
    if (other.user !== first.user || other.thread !== first.thread || other.run !== first.run) {
      throw new Error("authorization reads disagree on user, thread or run");
    }
  }
}

/**
 * Synthetic sign-in directory. Each login keeps its raw credential in the cookie header; an
 * authorization read projects only the user, thread and run that session may reach.
 */
function sessionFixture() {
  const sessions = new Map<string, SessionView>();
  return (rawCredential: string, view: SessionView) => {
    const response = new Response(null, {
      status: 200,
      headers: { "set-cookie": `rakazo.session=${rawCredential}; Path=/; HttpOnly` },
    });
    const cookie = sessionCookieHeader(response);
    sessions.set(cookie, view);
    return {
      read(): SessionView {
        const session = sessions.get(cookie);
        if (!session) throw new Error("signed-out session");
        return { thread: session.thread, run: session.run, user: session.user };
      },
    };
  };
}

const sample: SessionView = { thread: "t1", run: "r1", user: "u1" };

it("locates the same user's thread and run across two sign-ins", () => {
  const signIn = sessionFixture();
  const first = signIn("credential-one", sample).read();
  const second = signIn("credential-two", sample).read();
  const views = [first, second];
  expect(views).toEqual([sample, sample]);
  expect(Object.keys(first).sort()).toEqual(["run", "thread", "user"]);
  expect(assertSessions([sample, sample])).toBeUndefined();
  expect(assertSessions(views)).toBeUndefined();
});

it.each([
  ["user", { thread: "t1", run: "r1", user: "u2" }],
  ["thread", { thread: "t2", run: "r1", user: "u1" }],
  ["run", { thread: "t1", run: "r2", user: "u1" }],
] satisfies [string, SessionView][])(
  "aborts when the second read differs in %s, even with the same raw credential",
  (_field, changed) => {
    const signIn = sessionFixture();
    const first = signIn("shared-credential", sample).read();
    const second = signIn("shared-credential", changed).read();
    expect(second).toEqual(changed);
    expect(() => assertSessions([first, second])).toThrow("disagree on user, thread or run");
  },
);
