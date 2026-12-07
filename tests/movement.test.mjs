import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.self = globalThis;
await import('../js/rng.js');
await import('../js/rules.js');
const R = globalThis.CDRules;

function dish(config = {}) {
  const state = R.createGame({ seed: 'movement', arenaRadius: 440,
    moteCap: 0, moteRespawnPerTick: 0, ...config });
  const player = state.players[0];
  const cell = state.cells[0];
  Object.assign(cell, { x: 0, y: 0 });
  Object.assign(player.target, { x: 0, y: 0 });
  return { state, cell };
}

test('a burst creates an all-or-nothing fan paid for pellet by pellet', () => {
  const { state, cell } = dish({ burstPellets: 3 });
  const cost = 3 * R.PELLET_MASS;
  cell.mass = R.MIN_EJECT_MASS + cost - 1;
  assert.equal(R.applyCommand(state, 'p0', { type: 'eject' }).reason, 'cells-too-small');
  assert.equal(state.pellets.length, 0);
  cell.mass++;
  R.applyCommand(state, 'p0', { type: 'setTarget', x: 120, y: 0 });
  assert.equal(R.applyCommand(state, 'p0', { type: 'eject' }).ok, true);
  R.step(state);
  assert.equal(state.pellets.length, 3);
  assert.equal(cell.mass, R.MIN_EJECT_MASS);
  assert.equal(state.pellets.reduce((total, p) => total + p.mass, 0), cost);
  assert.ok(state.pellets[0].vy < 0);
  assert.equal(state.pellets[1].vy, 0);
  assert.ok(state.pellets[2].vy > 0);
  assert.equal(R.legalActions(state, 'p0').eject.reason, 'cooling');
  assert.deepEqual(state.movementEvents, [{ type: 'burst-eject', playerId: 'p0', count: 3 }]);
});

test('a held sprint outruns regular steering, leaves exact mass behind and stops charging when released', () => {
  const sprint = dish({ sprintEnabled: true });
  const normal = dish();
  for (const { state } of [sprint, normal]) R.applyCommand(state, 'p0', { type: 'setTarget', x: 270, y: 0 });
  R.applyCommand(sprint.state, 'p0', { type: 'sprint', active: true });
  for (let i = 0; i < 16; i++) { R.step(sprint.state); R.step(normal.state); }
  assert.ok(sprint.cell.x - normal.cell.x > 18);
  assert.ok(sprint.state.pellets.length >= 3);
  assert.ok(sprint.state.pellets.every(p => p.trail && p.x < sprint.cell.x));
  assert.equal(sprint.cell.mass + sprint.state.pellets.reduce((mass, p) => mass + p.mass, 0), 20);
  const saved = R.deserialize(R.serialize(sprint.state));
  R.step(saved);
  R.step(sprint.state);
  assert.equal(R.stateHash(saved), R.stateHash(sprint.state));
  R.applyCommand(sprint.state, 'p0', { type: 'sprint', active: false });
  const mass = sprint.cell.mass;
  for (let i = 0; i < 15; i++) R.step(sprint.state);
  assert.equal(sprint.cell.mass, mass);
});

test('fleeing motes move away from a nearby cell and can be caught by pursuing', () => {
  const { state } = dish({ fleeingMotes: true });
  state.motes = [
    { id: 900, x: 24, y: 0, mass: 1, fleeing: true },
    { id: 901, x: 24, y: 24, mass: 1 },
  ];
  R.step(state);
  assert.ok(state.motes[0].x > 24);
  assert.deepEqual(state.motes[1], { id: 901, x: 24, y: 24, mass: 1 });
  R.applyCommand(state, 'p0', { type: 'setTarget', x: 300, y: 0 });
  for (let i = 0; i < 40 && state.motes[0].id === 900; i++) R.step(state);
  assert.equal(state.motes.some(mote => mote.id === 900), false);
  assert.equal(state.stats.p0.motes, 1);
});

test('a large clump repels too-small cells intact and feeds a fitting cell', () => {
  const { state, cell } = dish({ clumpCount: 1 });
  state.clumps = [{ id: 900, x: 3, y: 0, mass: 30 }];
  R.step(state);
  assert.equal(state.clumps.length, 1);
  assert.equal(cell.mass, 20);
  assert.ok(cell.x < -6 && cell.vx < 0);
  assert.equal(state.movementEvents[0].type, 'clump-bump');
  Object.assign(cell, { mass: 44, x: 3, y: 0, vx: 0, vy: 0 });
  R.step(state);
  assert.equal(state.clumps.length, 0);
  assert.equal(cell.mass, 74);
  assert.equal(state.movementEvents[0].type, 'clump-eaten');
});

test('new movement state is opt-in and clumps are seeded and round-trip', () => {
  const old = dish().state;
  assert.equal(old.clumps, undefined);
  assert.equal(old.movementEvents, undefined);
  assert.equal(R.legalActions(old, 'p0').sprint, undefined);
  const props = { clumpCount: 5, fleeingMotes: true, moteCap: 40 };
  const a = dish(props).state;
  const b = dish(props).state;
  assert.equal(a.clumps.length, 5);
  assert.ok(a.motes.some(mote => mote.fleeing));
  assert.deepEqual(a.clumps, b.clumps);
  assert.equal(R.stateHash(R.deserialize(R.serialize(a))), R.stateHash(b));
});
