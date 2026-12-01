// Soak 21 S21a (the lead, after soak 21): (1) every empty !forage spot of the last 10 min, in the memory's merged failure
// and in forageCanRun (driver.log 2051, 2193, 2435: 23:59:20 a miss, 00:00:13 a miss 45 blocks off, 00:01:40 a forage ran
// ~10 blocks from the first); (2) a new shelter site whose walls or roof hold a tree part is no site (driver.log 1718-1731:
// two Dynamic Trees trunk shells at -102, 68/69, -30; try 1 failed), and the closing try logged; (3) #713 round 3 nit 1,
// a spare pickaxe said as a spare. Offline: the fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fakeWorld, SLOT } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import './agent.js'; // the real import order (commands/index.js first)
import { executeCommand } from './commands/index.js';
import { forageCanRun, FORAGE_AGAIN } from './commands/preconditions.js';
import { emptyFacts, buildMemory, recordFailure, MEMORY_FACTS } from './memory_facts.js';
import { siteProblem, siteRefusal, chooseSite } from './library/shelter.js';
import * as skills from './library/skills.js';

const quiet = (t, lines = null) => { t.mock.method(console, 'log', (...a) => lines?.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };
const agentFor = (bot, runs = []) => ({
    name: 'FRCFLD', blocked_actions: [], history: { facts: emptyFacts() }, bot,
    actions: { runAction: async (label, fn) => { runs.push(label); bot.output = ''; await fn(); return { success: true, message: `Action output:\n${bot.output}`, interrupted: false, timedout: false }; } },
});

// ---- (1) the empty forage spots ----
test('S21a (1), soak 21 2051/2193/2435: a miss, a miss 45 blocks off, then a !forage ~10 blocks from the first: refused (it ran: only the newest spot was kept)', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    const runs = [];
    const agent = agentFor(w.bot, runs);
    assert.match(await executeCommand(agent, '!forage'), /No ripe wild food within 24 blocks/);
    w.bot.entity.position = new Vec3(45, 64, 0);
    assert.match(await executeCommand(agent, '!forage'), /No ripe wild food within 24 blocks/, '45 blocks off: it runs');
    assert.deepEqual(runs, ['action:forage', 'action:forage']);
    assert.equal(w.bot.rotnForageMisses.length, 2);
    assert.equal(w.bot.rotnForageMiss, w.bot.rotnForageMisses[1], 'the newest, as before');
    w.bot.entity.position = new Vec3(10, 64, 0);
    const third = await executeCommand(agent, '!forage');
    assert.deepEqual(runs, ['action:forage', 'action:forage'], 'never ran');
    assert.match(third, /^Not foraging: you foraged within 24 blocks of here \d+ s ago and found nothing ripe/);
    // The memory: the merged !forage x2 keeps the earlier place.
    const text = buildMemory(agent, { facts: agent.history.facts, notes: '', now: Date.now() });
    const line = text.split('\n').find(l => l.startsWith('!forage x2: '));
    assert.ok(line, text);
    assert.match(line, /\(just now at 45, 64, 0, 35 E; before: just now at 0, 64, 0, 10 W\)$/);
});

test('S21a (1): forageCanRun: a spot past FORAGE_AGAIN.ms or out of its radius does not refuse; the newest spot in range is named', (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(10, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    const now = Date.now();
    w.bot.rotnForageMisses = [
        { pos: { x: 0, y: 64, z: 0 }, at: now - FORAGE_AGAIN.ms - 1, radius: 24 }, // in range, too old
        { pos: { x: 60, y: 64, z: 0 }, at: now - 1000, radius: 24 }, // new, 50 off
    ];
    w.bot.rotnForageMiss = w.bot.rotnForageMisses[1];
    assert.equal(forageCanRun({ bot: w.bot }), null);
    w.bot.rotnForageMisses.push({ pos: { x: 5, y: 64, z: 0 }, at: now - 3 * 60_000, radius: 24 }, { pos: { x: 12, y: 64, z: 0 }, at: now - 90_000, radius: 16 });
    const r = forageCanRun({ bot: w.bot });
    assert.equal(r?.code, 'foraged-here');
    assert.match(r.why, /within 16 blocks of here 2 min ago/, 'the newest one in range (90 s: 2 min)');
});

test('S21a (1): recordFailure keeps a merged repeat\'s earlier places of the last 10 min, 2+ blocks apart, at most 3; the line shows them newest first', () => {
    const facts = emptyFacts();
    const t0 = 1_000_000;
    const miss = (x, at) => recordFailure(facts, { cmd: '!forage', why: 'No ripe wild food', code: 'nothing-ripe', pos: { x, y: 64, z: 0 }, at });
    miss(0, t0);
    miss(1, t0 + 60_000); // 1 block from the first: not a place of its own
    miss(30, t0 + 120_000);
    miss(60, t0 + 180_000);
    miss(90, t0 + 240_000);
    const e = facts.failures.at(-1);
    assert.equal(e.count, 5);
    assert.deepEqual(e.pos, { x: 90, y: 64, z: 0 });
    assert.deepEqual(e.places.map(p => p.pos.x), [1, 30, 60], 'at most placesKept, newest last; 0 dropped (1 block from 1)');
    assert.equal(MEMORY_FACTS.placesMs, 10 * 60_000);
    const agent = { bot: { entity: { position: new Vec3(90, 64, 0) } } };
    const line = buildMemory(agent, { facts, notes: '', now: t0 + 240_000 }).split('\n').find(l => l.startsWith('!forage x5: '));
    assert.match(line, /\(just now at 90, 64, 0, here; before: 1 min ago at 60, 64, 0, 30 W; 2 min ago at 30, 64, 0, 60 W; 3 min ago at 1, 64, 0, 89 W\)$/);
    // Past placesMs: not shown.
    const late = buildMemory(agent, { facts, notes: '', now: t0 + 60_000 + MEMORY_FACTS.placesMs }).split('\n').find(l => l.startsWith('!forage x5: '));
    assert.doesNotMatch(late, / 1, 64, 0/);
});

// ---- (2) tree parts in a new site's walls or roof ----
test('S21a (2), soak 21 1718-1731: a trunk shell (or a branch or leaves) in a new site\'s walls or roof: no site ("a tree part in the walls"); the shelter the bot is in is not refused for it', (t) => {
    quiet(t);
    for (const part of ['dynamictrees:trunkshell', 'dynamictrees:oakbranch', 'dynamictrees:leaves_oak']) {
        const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '1,64,0': part, '1,65,0': part } });
        useRegistry(t, w.bot);
        const p = siteProblem(w.bot, new Vec3(0, 64, 0));
        assert.equal(p?.kind, 'tree', `${part}: ${JSON.stringify(p)}`);
        assert.equal(siteRefusal(w.bot, new Vec3(0, 64, 0), null), 'a tree part in the walls');
        assert.equal(siteProblem(w.bot, new Vec3(0, 64, 0), { occupied: true }), null, `${part}: a repair keeps what it has`);
        const best = chooseSite(w.bot, 2);
        assert.ok(best, 'another site');
        const shell = [-1, 1].flatMap(d => [new Vec3(d, 0, 0), new Vec3(0, 0, d)]).flatMap(o => [best.feet.plus(o), best.feet.plus(o).offset(0, 1, 0)]).concat([best.feet.offset(0, 2, 0)]);
        assert.ok(!shell.some(c => c.equals(new Vec3(1, 64, 0)) || c.equals(new Vec3(1, 65, 0))), `${part}: the chosen site ${best.feet} has no tree part in its shell`);
    }
});

// ---- (3) #713 round 3 nit 1 ----
test('S21a (3): the pickaxe broke and a spare of the same name went to the off hand: "a spare stone_pickaxe into the off hand", not "back"', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '0,65,0': 'cobblestone' }, slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1], 20: ['stone_pickaxe', 1] } });
    useRegistry(t, w.bot);
    w.bot.tool.equipForBlock = async () => {};
    const dig = w.bot.dig;
    w.bot.dig = async (block, ...rest) => { const r = await dig.call(w.bot, block, ...rest); w.bot.inventory.slots[36] = null; return r; };
    assert.equal(await skills.breakBlockAt(w.bot, 0, 65, 0), true);
    assert.ok(lines.includes('[hands] a spare stone_pickaxe into the off hand after the dig (a death keeps the off hand)'), lines.join('\n'));
    assert.ok(!lines.some(l => /the stone_pickaxe back in the off hand/.test(l)), lines.join('\n'));
});
