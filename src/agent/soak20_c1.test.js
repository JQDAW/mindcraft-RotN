// Soak 20 S20c-1 (/home/rv/s20-plan-skills.md items 4, 5a, 5b; soak 20 note 3): the seed-name parser, the full-inventory
// hunt refusal, the jump-and-place diagnostics, the facts line's and the standing goal's dirt count. j = the soak 20
// driver log (test/evidence/g4/g4soak-20-20261128/driver.log). Offline: the fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fakeWorld } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import './agent.js'; // the real import order (commands/index.js first)
import { parseCommandMessage, executeCommand } from './commands/index.js';
import { attackCanRun, attackTexts } from './commands/preconditions.js';
import { emptyFacts } from './memory_facts.js';
import { placeHereResult } from './library/escape.js';
import { buildMemory } from './memory_facts.js';

const quiet = (t, lines = null) => { t.mock.method(console, 'log', (...a) => lines?.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };

// ---- item 4: j:2392-2419 ----
test('S20c-1 (j:2392-2419): a Dynamic Trees seed name is kept as given (was "spruceseeds": Invalid item type, 3 discards in a row)', (t) => {
    quiet(t);
    const w = fakeWorld({ slots: { 9: ['dynamictrees:spruceseed', 11], 10: ['dynamictreesbop:yellowautumnseed', 3] } });
    useRegistry(t, w.bot);
    assert.deepEqual(parseCommandMessage('!discard("dynamictrees:spruceseed", 11)'), { commandName: '!discard', args: ['dynamictrees:spruceseed', 11] });
    assert.deepEqual(parseCommandMessage('!discard("dynamictreesbop:yellowautumnseed", 3)'), { commandName: '!discard', args: ['dynamictreesbop:yellowautumnseed', 3] });
});

test('S20c-1: the upstream fix still applies where it helps (wheat_seed -> wheat_seeds, a 1.12 item); an unknown name stays as typed for its "Invalid" reply', (t) => {
    quiet(t);
    const w = fakeWorld({ slots: { 9: ['wheat_seeds', 2] } });
    useRegistry(t, w.bot);
    const r = parseCommandMessage('!discard("wheat_seed", 2)');
    assert.equal(typeof r, 'object', String(r));
    assert.match(r.args[0], /wheat_seeds$/);
    const bad = parseCommandMessage('!discard("nosuchmod:fooseed", 1)');
    assert.match(bad, /^Invalid item type: nosuchmod:fooseed\./, 'not "fooseeds"');
});

// ---- item 5a: j:2628-2634 (01:15:56): a hen killed with a full inventory, "Dropped the animania:raw_prime_chicken" ----
const HEN = 'animania:hen_rhode_island_red';
function fullWorld({ food = 18, foodHeld = true, free = 0 } = {}) {
    const slots = {};
    for (let i = 9; i <= 44; i++) slots[i] = ['cobblestone', 64];
    slots[36] = ['spartanweaponry:club_wood', 1];
    if (foodHeld) slots[10] = ['bread', 4];
    for (let k = 0; k < free; k++) delete slots[20 + k];
    const w = fakeWorld({ at: new Vec3(0, 64, 0), food, slots, timeOfDay: 1000 });
    w.addEntity({ name: HEN, type: 'mob', position: new Vec3(2, 64, 0), metadata: {} });
    return w;
}
const agentFor = (bot, runs = []) => ({
    name: 'FRCFLD', blocked_actions: [], history: { facts: emptyFacts() }, bot,
    actions: { runAction: async (label, fn) => { runs.push(label); bot.output = ''; await fn(); return { success: true, message: `Action output:\n${bot.output}`, interrupted: false, timedout: false }; } },
});

test('S20c-1 (j:2628): a full inventory and food not low: the model\'s hunt is refused before anything runs; one free slot, or a giver: it runs', async (t) => {
    quiet(t);
    const w = fullWorld();
    useRegistry(t, w.bot);
    assert.deepEqual(attackCanRun({ bot: w.bot }, HEN), { code: 'inventory-full', why: attackTexts.inventoryFull(HEN) });
    assert.match(attackTexts.inventoryFull(HEN), /^Not hunting animania:hen_rhode_island_red: your inventory is full \(no free slot\), so its meat would drop on the ground\. !discard something you do not need first, then hunt\.$/);
    const runs = [];
    const reply = await executeCommand(agentFor(w.bot, runs), `!attack("${HEN}")`);
    assert.deepEqual(runs, [], 'nothing ran');
    assert.equal(reply, attackTexts.inventoryFull(HEN));
    assert.equal(attackCanRun({ bot: w.bot }, HEN, { sender: 'Player1' }), null, 'a giver\'s hunt runs');
    const one = fullWorld({ free: 1 });
    __setRegistryForTest(one.bot.registry);
    assert.equal(attackCanRun({ bot: one.bot }, HEN), null, 'one free slot');
});

test('S20c-1 (the lead\'s answer): food at EAT_NOW_AT or lower, or none held: the hunt runs and says the meat will drop unless a slot is freed', async (t) => {
    quiet(t);
    const low = fullWorld({ food: 6 });
    useRegistry(t, low.bot);
    assert.equal(attackCanRun({ bot: low.bot }, HEN), null, 'food 6 (EAT_NOW_AT)');
    const runs = [];
    const reply = await executeCommand(agentFor(low.bot, runs), `!attack("${HEN}")`);
    assert.deepEqual(runs, ['action:attack'], 'the perform ran');
    assert.ok(reply.includes(attackTexts.meatWillDrop(HEN)), reply);
    assert.match(attackTexts.meatWillDrop(HEN), /^Warning: your inventory is full \(no free slot\): the animania:hen_rhode_island_red's meat will drop on the ground unless you free a slot first\.$/);
    const none = fullWorld({ food: 18, foodHeld: false });
    __setRegistryForTest(none.bot.registry);
    assert.equal(attackCanRun({ bot: none.bot }, HEN), null, 'no food held');
});

// ---- item 5b: j:291, j:489 (00:34, before any death): two jump-and-place failures with no detail in the journal ----
test('S20c-1 (j:291, j:489): a jump-and-place whose block does not stay logs one [place] line (held stack, slot, counts, the block against, the bot at the place); the reply is unchanged', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), ground: [{ below: 64, block: 'dirt' }], slots: { 36: ['log', 4] }, timeOfDay: 1000 });
    useRegistry(t, w.bot);
    w.bot.placeBlock = () => Promise.resolve(); // the server never placed it
    const r = await placeHereResult(w.bot, 'log');
    assert.deepEqual([r.ok, r.code], [false, 'jump-failed']);
    assert.match(r.why, /^Could not place log at 0, 64, 0: you are in that cell, and the jump-and-place did not take \(still at /);
    const line = lines.find(l => l.startsWith('[place] '));
    assert.ok(line, lines.join('\n'));
    assert.match(line, /^\[place\] the jump-and-place of log at 0, 64, 0 did not take: held log in slot 36 \(hotbar 0\): 4 before, 4 after; against dirt at 0, 63, 0 \(face up\); the place sent at y \d+\.\d\d \((on the ground|in the air)\); now air at 0, 64, 0, the feet at /);
});

// ---- soak 20 (#701 review 5; j:2776, the facts at 01:51:16 vs the standing goal at 01:51:44): no pickaxe, the same count ----
test('S20c-1 (j:2776): no pickaxe: the facts line counts the shelter blocks as dirt (dirt blocks and piles / 4), the same as the standing goal; with a pickaxe, stone or cobble as before', (t) => {
    quiet(t);
    const reserves = (slots) => {
        const w = fakeWorld({ at: new Vec3(0, 64, 0), food: 12, slots });
        __setRegistryForTest(w.bot.registry);
        const text = buildMemory({ bot: w.bot }, { facts: emptyFacts(), notes: '', now: 0 });
        return text.split('\n').find(l => l.startsWith('Reserves: '));
    };
    t.after(() => __setRegistryForTest(null));
    // Soak 20 after the death: 24 dirt (kept in the main hand) and 32 dirt piles: 32 blocks; the goal said "you have 32".
    assert.match(reserves({ 37: ['dirt', 24], 10: ['betterwithmods:dirt_pile', 32] }), /^Reserves: shelter blocks 32 of 14 \(dirt: no pickaxe yet; counted now, new crafts included\);/);
    assert.match(reserves({ 37: ['dirt', 4], 11: ['cobblestone', 2] }), /^Reserves: shelter blocks 4 of 14 \(dirt: no pickaxe yet; 10 short; counted now, new crafts included\), stone or cobble 2;/);
    assert.match(reserves({ 37: ['dirt', 4], 11: ['cobblestone', 9], 12: ['stone_pickaxe', 1] }), /^Reserves: shelter blocks 9 of 14 \(stone or cobble; 5 short; counted now, new crafts included\), dirt 4;/);
});
