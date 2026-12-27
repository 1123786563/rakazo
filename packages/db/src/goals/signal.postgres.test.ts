import { randomUUID } from "node:crypto";
import { negotiateGoalSignal } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { publishGoalChangeIn } from "@rakazo/db";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { spaceChangesTopic } from "../spaces/space-changes.js";
import type { GoalSession } from "./scope.js";
import type { GoalMembership } from "./signal.js";
import {
  currentGoalMembership,
  goalChangesTopic,
  publishGoalChangeIn as sourcePublishGoalChangeIn,
} from "./signal.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

/** What a listener unpacks from the channel. The topic alone decides who is told. */
type Envelope = { topic: string; payload: string };

type Member = { name: string; userId: string; membershipId: string };

const byTopic = (a: Envelope, b: Envelope) => a.topic.localeCompare(b.topic);

/** The goal signal as a follower receives it: the marker, with no goal id, title or preview. */
const goalChangeOn = (topic: string): Envelope => ({
  topic,
  payload: JSON.stringify({ type: "goals" }),
});

describePostgres("goal change signals (PostgreSQL)", () => {
  it("exports the source publisher from the database package root", () => {
    expect(publishGoalChangeIn).toBe(sourcePublishGoalChangeIn);
  });

  const suffix = randomUUID();
  const organization = `goal-signal-org-${suffix}`;
  const space = `goal-signal-space-${suffix}`;
  const otherSpace = `goal-signal-other-${suffix}`;
  const reason = "goal signal test";
  const userIds: string[] = [];
  const received: Envelope[] = [];
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let listener: PoolClient;
  let writer: Member;
  let reader: Member;
  let outsider: Member;
  let writerMembership: GoalMembership;
  let readerMembership: GoalMembership;
  let writerTopic: string;
  let readerTopic: string;

  // A person of the organization, joined to one Space as one member instance.
  const addMember = async (name: string, spaceId: string): Promise<Member> => {
    const userId = `goal-signal-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    return { name, userId, membershipId: membership.id };
  };

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  // The member instance the server reads for a session. A topic is built from this, never from
  // an id a client sends.
  const follow = async (member: Member, spaceId = space): Promise<GoalMembership> => {
    const session = sessionOf(member, spaceId);
    const membership = await runAsTenant(session, () => currentGoalMembership(prisma, session));
    if (!membership) throw new Error(`${member.name} is not a member of the Space`);
    return membership;
  };

  // A publish the way a request runs it: inside the signed-in member's context and transaction.
  const publish = (session: GoalSession, membership: GoalMembership): Promise<void> =>
    runAsTenant(session, () => prisma.$transaction((tx) => publishGoalChangeIn(tx, membership)));

  // A round trip on the listener drains what the commits before it delivered. Every signal since
  // the last check is compared with what the case expects.
  const expectSignals = async (expected: Envelope[]): Promise<Envelope[]> => {
    await listener.query("SELECT 1");
    const signals = received.splice(0).sort(byTopic);
    expect(signals).toEqual([...expected].sort(byTopic));
    return signals;
  };

  // Keeps a rejection from going unhandled while the case holds a transaction open.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal signals", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    writer = await addMember("writer", space);
    reader = await addMember("reader", space);
    outsider = await addMember("outsider", otherSpace);
    writerMembership = await follow(writer);
    readerMembership = await follow(reader);
    writerTopic = goalChangesTopic(writerMembership);
    readerTopic = goalChangesTopic(readerMembership);

    // One listener for the whole file, on the channel the fanout opens. It keeps what a goal
    // follower anywhere and a Space follower of `space` would each receive.
    listener = await db.pool.connect();
    listener.on("notification", ({ payload }) => {
      if (!payload) return;
      const signal: Envelope = JSON.parse(payload);
      if (signal.topic.startsWith("goal-changes:") || signal.topic === spaceChangesTopic(space)) {
        received.push(signal);
      }
    });
    await listener.query("LISTEN rakazo_events");
  });

  afterAll(async () => {
    listener?.release(true);
    if (!prisma) return;
    try {
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("after the commit tells only the writer's member instance, once, with no content", async () => {
    // Both topics are the ones the server builds for each member's own session, and two members
    // of one Space never share one.
    expect([writerMembership, readerMembership]).toEqual([
      { spaceId: space, memberId: writer.membershipId },
      { spaceId: space, memberId: reader.membershipId },
    ]);
    expect(readerTopic).not.toBe(writerTopic);

    await publish(sessionOf(writer), writerMembership);

    // Exactly one envelope: the reader's topic and the Space-wide topic got nothing.
    const [signal] = await expectSignals([goalChangeOn(writerTopic)]);
    // Not the empty catch-up a listener gets when it (re)connects, which says anything may have
    // changed. This says a change happened, and names no goal.
    expect(signal!.payload).not.toBe("");
    const marker: unknown = JSON.parse(signal!.payload);
    expect(Object.keys(marker as object)).toEqual(["type"]);
    expect(marker).toEqual(negotiateGoalSignal({ version: 1, goals: true }, marker));
  });

  it("tells both members nothing when the transaction rolls back", async () => {
    const refusal = new Error("the change was refused");
    const failure: unknown = await runAsTenant(sessionOf(writer), () =>
      prisma.$transaction(async (tx) => {
        await publishGoalChangeIn(tx, writerMembership);
        await publishGoalChangeIn(tx, readerMembership);
        throw refusal;
      }),
    ).catch((error: unknown) => error);
    expect(failure).toBe(refusal);

    await expectSignals([]);
  });

  it("holds the signal until the transaction commits and takes no lock meanwhile", async () => {
    const signalled = deferred();
    const commit = deferred();
    const transaction = track(
      runAsTenant(sessionOf(writer), () =>
        prisma.$transaction(
          async (tx) => {
            await publishGoalChangeIn(tx, writerMembership);
            signalled.resolve();
            await commit.promise;
          },
          { timeout: 20_000 },
        ),
      ),
    );
    await signalled.promise;
    try {
      await expectSignals([]);
      // The publish waits for no listener and leaves the member row free: while the transaction
      // is open, another connection still takes that row without waiting.
      const other = await runAsSystem(`${reason}: row lock`, () => db.pool.connect());
      try {
        await other.query('SELECT "id" FROM "space_members" WHERE "id" = $1 FOR UPDATE NOWAIT', [
          writerMembership.memberId,
        ]);
      } finally {
        other.release();
      }
    } finally {
      commit.resolve();
    }
    await transaction;

    await expectSignals([goalChangeOn(writerTopic)]);
  });

  it("tells a member who left nothing", async () => {
    await system.spaceMember.delete({ where: { id: reader.membershipId } });
    await runAsSystem(reason, () =>
      prisma.$transaction((tx) => publishGoalChangeIn(tx, readerMembership)),
    );

    await expectSignals([]);
  });

  it("gives an account that returns a new member instance, and never signals the old topic", async () => {
    const session = sessionOf(reader);
    const old = readerMembership;
    await system.spaceMember.deleteMany({ where: { id: old.memberId } });
    const returned = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: reader.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });

    const current = await follow(reader);
    expect(current).toEqual({ spaceId: space, memberId: returned.id });
    expect(goalChangesTopic(current)).not.toBe(goalChangesTopic(old));

    await publish(session, current);
    await expectSignals([goalChangeOn(goalChangesTopic(current))]);
    await publish(session, old);
    await expectSignals([]);
  });

  it("gives a session that is not a member nothing to follow", async () => {
    const outside = sessionOf(outsider);
    expect(await runAsTenant(outside, () => currentGoalMembership(prisma, outside))).toBeNull();

    const elsewhere = await follow(outsider, otherSpace);
    expect(elsewhere).toEqual({ spaceId: otherSpace, memberId: outsider.membershipId });
    // The topic is limited by the member and the Space together: the outsider's member id under
    // `space` names no member, so no follower of any goal topic is told.
    const stray = { spaceId: space, memberId: elsewhere.memberId };
    expect(goalChangesTopic(stray)).not.toBe(goalChangesTopic(elsewhere));
    await publish(sessionOf(writer), stray);

    await expectSignals([]);
  });

  it("sends one signal per change and tells the Space nothing", async () => {
    const session = sessionOf(writer);
    await publish(session, writerMembership);
    await publish(session, writerMembership);

    // Two envelopes, both on the writer's topic: no Space-wide envelope among them.
    await expectSignals([goalChangeOn(writerTopic), goalChangeOn(writerTopic)]);
  });
});
