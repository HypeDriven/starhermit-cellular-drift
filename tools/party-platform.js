(() => {
  const solo = globalThis.game;
  const rules = globalThis.CDRules;
  const tickMs = 1000 / rules.TICK_RATE;
  const roomMarker = 'cellular-party';

  function bindings(ctx) {
    const two = ctx.players.filter(player => !player.ai);
    if (two.length !== 2) return null;
    const roster = ctx.room.roster || [];
    const rows = roster.filter(seat => !seat.ai && two.some(player => player.id === seat.userId))
      .sort((a, b) => a.team - b.team || a.slot - b.slot);
    const ordered = rows.length === 2 ? rows.map(seat => two.find(player => player.id === seat.userId)) : two;
    return ordered.map((player, index) => ({
      userId: player.id,
      id: 'p' + index,
      name: String(player.displayName || player.name || 'Cell ' + (index + 1)).slice(0, 35),
    }));
  }

  function startParty(ctx) {
    const seats = bindings(ctx);
    if (!seats) return { ok: false, error: 'A party needs two players.' };
    const arena = rules.createGame({
      contentId: 'party-dish',
      mode: 'party',
      seed: ctx.sessionId,
      playerName: seats[0].name,
      partyPlayerName: seats[1].name,
      arenaRadius: 460,
      moteCap: 130,
      moteRespawnPerTick: 0.25,
      barbCount: 3,
      durationTicks: 90 * rules.TICK_RATE,
      goal: { type: 'party', motes: 36, count: 2 },
      rivals: [
        { name: 'Rival 1', hue: 35, skill: 0.24 },
        { name: 'Rival 2', hue: 80, skill: 0.36 },
        { name: 'Rival 3', hue: 135, skill: 0.48 },
      ],
    });
    for (let i = 0; i < 2; i++) {
      const cell = arena.cells[i];
      arena.players[i].target = { x: cell.x, y: cell.y };
      cell.mass = arena.stats[cell.playerId].spawnedMass = 25;
      // Each partner can see nearby forage from their own camera.
      for (let k = 0; k < 12; k++) {
        const angle = k * Math.PI / 6, distance = k % 2 ? 34 : 50;
        const mote = arena.motes[i * 12 + k];
        mote.x = cell.x + Math.cos(angle) * distance;
        mote.y = cell.y + Math.sin(angle) * distance;
      }
    }
    return {
      ok: true,
      sessionState: { mode: roomMarker, arena, seats, ready: [], lastStepAt: null, summary: { status: 'active' } },
    };
  }

  function partyView(state) {
    const a = state.arena;
    return {
      type: roomMarker,
      waiting: state.lastStepAt === null,
      seats: state.seats.map(({ userId, id }) => ({ userId, id })),
      state: {
        tick: a.tick, phase: a.phase, terminalReason: a.terminalReason, winnerId: a.winnerId, seed: a.seed,
        arena: a.arena, config: a.config, cells: a.cells, motes: a.motes, pellets: a.pellets, barbs: a.barbs,
        stats: a.stats,
        players: a.players.map(({ id, name, kind, hue, alive, invalidCount, rank, ejectCooldownUntil, eliminatedBy }) =>
          ({ id, name, kind, hue, alive, invalidCount, rank, ejectCooldownUntil, eliminatedBy })),
      },
    };
  }

  function partyUpdate(state, to = 'all') {
    const result = { ok: true, sessionState: state, broadcast: [{ to, data: partyView(state) }] };
    if (state.arena.phase === 'terminal') {
      state.summary = { status: 'finished' };
      result.result = { kind: 'finished', reason: state.arena.terminalReason };
    }
    return result;
  }

  function partyMessage(ctx) {
    const state = ctx.sessionState;
    const seat = state.seats.find(player => player.userId === ctx.message.from);
    if (!seat) return { ok: false, error: 'Player is not seated in this party.' };
    const data = ctx.message.data || {};
    if (data.type === 'sync') {
      if (!state.ready.includes(seat.id)) state.ready.push(seat.id);
      if (state.ready.length === 2 && state.lastStepAt === null) {
        state.lastStepAt = ctx.now + 850;
        return partyUpdate(state);
      }
      return partyUpdate(state, [seat.userId]);
    }
    if (data.type === 'leave') {
      rules.applyCommand(state.arena, seat.id, { type: 'surrender' });
      return partyUpdate(state);
    }
    if (data.type !== 'split' && data.type !== 'eject') return { ok: false, error: 'Unknown party action.' };
    const id = typeof data.id === 'string' ? data.id.slice(0, 32) : undefined;
    rules.applyCommand(state.arena, seat.id, { type: data.type, id });
    return { ok: true, sessionState: state };
  }

  function partyTick(ctx) {
    const state = ctx.sessionState;
    const a = state.arena;
    if (a.phase === 'terminal') return { ok: true };
    for (const seat of state.seats) {
      if (ctx.presence?.[seat.userId]?.left && a.players.find(player => player.id === seat.id)?.alive) {
        rules.applyCommand(a, seat.id, { type: 'surrender' });
      }
    }
    if (a.phase === 'terminal') return partyUpdate(state);
    if (state.lastStepAt === null || state.lastStepAt > ctx.now) return { ok: true, sessionState: state };
    for (const input of ctx.inputs || []) {
      const seat = state.seats.find(player => player.userId === input.from);
      if (!seat) continue;
      const { x, y } = input.data || {};
      if (Number.isFinite(x) && Number.isFinite(y)) rules.applyCommand(a, seat.id, { type: 'setTarget', x, y });
    }
    const pending = Math.floor((ctx.now - state.lastStepAt) / tickMs + 1e-6);
    if (!pending) return { ok: true, sessionState: state };
    const steps = Math.min(5, pending);
    state.lastStepAt = pending > 5 ? ctx.now : state.lastStepAt + steps * tickMs;
    for (let i = 0; i < steps && a.phase === 'active'; i++) rules.step(a);
    return partyUpdate(state);
  }

  globalThis.game = {
    tickRateHz: 15,
    createSession(ctx) {
      if (!ctx.room) return solo.createSession(ctx);
      if (ctx.room.metadata?.kind !== roomMarker) return { ok: false, error: 'Unknown room type.' };
      return startParty(ctx);
    },
    onPlayerMessage(ctx) {
      return ctx.sessionState?.mode === roomMarker ? partyMessage(ctx) : solo.onPlayerMessage(ctx);
    },
    onTick(ctx) {
      return ctx.sessionState?.mode === roomMarker ? partyTick(ctx) : solo.onTick(ctx);
    },
  };
})();
