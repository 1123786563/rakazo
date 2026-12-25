import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`CREATE TABLE computer_control (
    computer integer PRIMARY KEY, holder text NOT NULL, token text NOT NULL,
    generation integer NOT NULL, inputs integer NOT NULL DEFAULT 0
  )`);
  const agent = { holder: "agent", token: "alpha", generation: 1 };
  await db.query(
    "INSERT INTO computer_control (computer, holder, token, generation) VALUES (1, $1, $2, $3)",
    [agent.holder, agent.token, agent.generation],
  );

  async function transfer(from, holder, token) {
    const { rows } = await db.query(
      `UPDATE computer_control SET holder = $4, token = $5, generation = generation + 1
       WHERE computer = 1 AND holder = $1 AND token = $2 AND generation = $3
       RETURNING holder, token, generation`,
      [from.holder, from.token, from.generation, holder, token],
    );
    assert.deepEqual(rows, [{ holder, token, generation: from.generation + 1 }]);
    return rows[0];
  }

  let rejected = 0;
  async function input({ holder, token, generation }, allowed) {
    const { rowCount } = await db.query(
      `UPDATE computer_control SET inputs = inputs + 1
       WHERE computer = 1 AND holder = $1 AND token = $2 AND generation = $3`,
      [holder, token, generation],
    );
    assert.equal(rowCount, allowed ? 1 : 0, `${holder} input at generation ${generation}`);
    if (!rowCount) rejected++;
  }

  await input(agent, true);
  const human = await transfer(agent, "human", "beta");
  await input(agent, false);
  await input({ ...human, token: agent.token }, false);
  await input({ ...human, holder: agent.holder }, false);
  await input(human, true);

  const resumed = await transfer(human, "agent", "gamma");
  await input(human, false);
  await input(agent, false);
  await input({ ...resumed, token: human.token }, false);
  await input({ ...resumed, token: agent.token }, false);
  await input({ ...resumed, generation: human.generation }, false);
  await input({ ...resumed, generation: agent.generation }, false);
  await input(resumed, true);

  const { rows } = await db.query("SELECT inputs AS accepted, generation FROM computer_control");
  assert.deepEqual(rows, [{ accepted: 3, generation: 3 }]);
  return { ...rows[0], rejected };
}
