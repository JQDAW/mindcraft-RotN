// skills-rotn D2b: building the first-night shelter from inside, offline. A fake world (dirt
// below y 64, air above, plus what a test sets), a fake bot that places and digs in it the way the
// server would allow (the target must be free, against a solid block, outside the bot's hitbox and
// within reach), and the real 3.3.4 dump for what is sturdy, liquid or falling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { __setRegistryForTest } from '../../utils/mcdata.js';
import { shelterItems, siteNeeds, siteProblem, chooseSite, buildShelter, firmFloor, LATE_UPDATE_MS, SHELTER_SPARE, SHELTER_GAP, SETTLE, retreatPlan, backAway, heldCells, BACK_AWAY, wallItems, mobProof, nearbyDiggers, heldTools, blockDefeat } from './shelter.js';
import { getCommand } from '../commands/index.js';
import { burrowsFrom, burrowRanges, burrowThreat, burrowStep, takeBurrowStep, burrowAway, BURROW } from './burrow.js';

const reg = minecraftData('1.12.2');
__setRegistryForTest(reg);
const key = (p) => `${p.x},${p.y},${p.z}`;
// A world cell is a block name, or {name, metadata} (G3 round 6 B: modded blocks, which the
// vanilla registry does not know, are whole blocks here).
const blockOf = (v, position) => {
    const { name, metadata = 0, shapes } = typeof v === 'string' ? { name: v } : v;
    const b = reg.blocksByName[name];
    return { name, metadata, boundingBox: b?.boundingBox ?? 'block', material: b?.material, position, canHarvest: () => true, ...(shapes ? { shapes } : {}) };
};
const REACH = 4.5;

/** The bot's hitbox (0.6 wide, 1.8 high) overlaps the cell at q. */
const hitsBot = (pos, q) => pos.x + 0.3 > q.x && pos.x - 0.3 < q.x + 1 && pos.z + 0.3 > q.z && pos.z - 0.3 < q.z + 1
    && pos.y + 1.8 > q.y && pos.y < q.y + 1;

function fakeBot({ cobble = 10, pickaxe = true, set = {}, at = new Vec3(0.5, 64, 0.5), late = {}, items: more = [] } = {}) {
    const world = new Map(Object.entries(set));
    const items = [];
    if (cobble > 0) items.push({ name: 'cobblestone', metadata: 0, count: cobble });
    if (pickaxe) items.push({ name: 'stone_pickaxe', metadata: 0, count: 1 });
    items.push(...more);
    const placed = [], dug = [], tries = [];
    let looking = null;
    const bot = {
        output: '',
        entity: { position: at.clone(), onGround: true },
        inventory: { items: () => items.filter(i => i.count > 0) },
        modes: { isOn: () => false },
        game: { gameMode: 'survival' },
        tool: { equipForBlock: async () => {} },
        heldItem: null,
        blockAt: (p) => {
            const q = p.floored();
            return blockOf(world.get(key(q)) ?? (q.y < 64 ? 'dirt' : 'air'), q);
        },
        equip: (item) => { bot.heldItem = item; return Promise.resolve(); }, // placeBlock places the held stack
        lookAt: (p) => { looking = p; return Promise.resolve(); },
        // Walking forward moves the bot 0.1 towards where it looks (sneaking pace).
        setControlState: (control, on) => {
            if (control !== 'forward' || !on || !looking) return;
            const pos = bot.entity.position, dx = looking.x - pos.x, dz = looking.z - pos.z, d = Math.hypot(dx, dz);
            if (d > 0) bot.entity.position = pos.offset(dx / d * Math.min(0.1, d), 0, dz / d * Math.min(0.1, d));
        },
        placeBlock: (ref, face) => {
            const target = ref.position.plus(face);
            tries.push(key(target));
            assert.notEqual(ref.boundingBox, 'empty', 'placed against a solid block');
            const eye = bot.entity.position.offset(0, 1.62, 0);
            if (hitsBot(bot.entity.position, target)) return Promise.reject(new Error('the block would hit the bot'));
            if (eye.distanceTo(target.offset(0.5, 0.5, 0.5)) > REACH) return Promise.reject(new Error('out of reach'));
            if (bot.blockAt(target).boundingBox !== 'empty' && !/water/.test(bot.blockAt(target).name)) return Promise.reject(new Error('occupied'));
            const how = late[key(target)];
            if (how === 'dropped') { delete late[key(target)]; return Promise.resolve(); } // the server lost it
            const held = bot.heldItem ?? items.find(i => i.name === 'cobblestone');
            held.count--;
            placed.push(key(target));
            const block = { name: held.name, metadata: held.metadata ?? 0 };
            if (how === 'late') { // the update comes after mineflayer gave up
                delete late[key(target)];
                setTimeout(() => world.set(key(target), block), 100);
                return Promise.reject(new Error('Event blockUpdate did not fire within timeout of 2000ms'));
            }
            world.set(key(target), block);
            return Promise.resolve();
        },
        dig: (b) => { world.set(key(b.position), 'air'); dug.push(key(b.position)); return Promise.resolve(); },
    };
    return { bot, placed, dug, tries, world, items };
}

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** A finished cobblestone shelter at 0 64 0, with changes. */
function shellAt(changes = {}) {
    const set = {};
    for (const [x, z] of SIDES) { set[`${x},64,${z}`] = 'cobblestone'; set[`${x},65,${z}`] = 'cobblestone'; }
    set['0,66,0'] = 'cobblestone';
    return { ...set, ...changes };
}

test('D2b: on flat dirt with 10 cobblestone the bot closes a shelter in its own cell, from inside', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot();
    const r = await buildShelter(bot);
    assert.equal(r.closed, true, bot.output);
    assert.equal(r.placed, 10, '8 walls, a block to hold the roof, the roof');
    assert.ok(r.feet.equals(new Vec3(0, 64, 0)));
    assert.ok(!placed.includes('0,64,0') && !placed.includes('0,65,0'), 'the 1x2 space stays free');
    assert.equal(placed.at(-1), '0,66,0', 'the roof last');
    assert.match(bot.output, /Shelter closed at 0, 64, 0: placed 10 blocks\. The floor is dirt, not rock\./);
    assert.equal(bot.rotnStationary, false, 'unstuck is back on afterwards');
});

test('D2b review 5 and 7: off the middle of the cell it first sneaks to the middle, so no wall hits its hitbox', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, tries } = fakeBot({ at: new Vec3(0.75, 64, 0.2) });
    const r = await buildShelter(bot);
    assert.equal(r.closed, true, bot.output);
    assert.equal(tries.length, 10, 'no placement was refused for hitting the bot');

    const stuck = fakeBot({ at: new Vec3(0.75, 64, 0.2) });
    stuck.bot.setControlState = () => {}; // it cannot move
    const s = await buildShelter(stuck.bot);
    assert.equal(s.closed, false);
    assert.deepEqual(stuck.tries, []);
    assert.match(stuck.bot.output, /Could not stand in the middle of the shelter site at 0, 64, 0, so a wall could hit you; not building\./);
});

test('D2b: too few sturdy blocks: it says how many it needs and places nothing', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot({ cobble: 9 });
    const r = await buildShelter(bot);
    assert.equal(r.closed, false);
    assert.deepEqual(placed, []);
    assert.match(bot.output, /A shelter at 0, 64, 0 needs 10 sturdy blocks \(cobblestone or stone\); you have 9\./);
    assert.deepEqual(shelterItems(fakeBot({ cobble: 0 }).bot), [], 'dirt, logs and the pickaxe do not count');
});

test('D2b review 2: without a pickaxe it does not seal itself in', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot({ pickaxe: false });
    const r = await buildShelter(bot);
    assert.equal(r.closed, false);
    assert.deepEqual(placed, []);
    // Round 9 B (fix f): the line leads with the dirt it lacks; the pickaxe reason follows.
    assert.match(bot.output, /Not building a shelter at 0, 64, 0: you have 0 dirt and 0 dirt piles, .* Without a pickaxe only dirt will do: you could not dig out of rock walls again\./);
});

test('D2b: a breached shelter is repaired with one block; dirt in a wall is dug and replaced', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed, dug } = fakeBot({ cobble: 2, set: shellAt({ '1,65,0': 'air', '-1,64,0': 'dirt' }) });
    assert.equal(siteNeeds(bot, new Vec3(0, 64, 0)).blocks, 2);
    const r = await buildShelter(bot);
    assert.equal(r.closed, true);
    assert.deepEqual(dug, ['-1,64,0']);
    assert.deepEqual(placed.sort(), ['-1,64,0', '1,65,0']);
});

test('D2b review 1 and 7: no digging under gravel or sand, or next to water or lava outside the shell', async (t) => {
    t.mock.method(console, 'log', () => {});
    const feet = new Vec3(0, 64, 0);
    // A dirt roof with gravel on it: digging the roof drops the gravel into the head space.
    const gravel = fakeBot({ set: shellAt({ '0,66,0': 'dirt', '0,67,0': 'gravel' }) });
    assert.match(siteNeeds(gravel.bot, feet).unsafe, /gravel above 0, 66, 0 would fall in/);
    const r = await buildShelter(gravel.bot, { site: feet });
    assert.equal(r.closed, false);
    assert.deepEqual(gravel.dug, [], 'nothing dug');
    assert.match(gravel.bot.output, /Cannot build the shelter at 0, 64, 0: gravel above 0, 66, 0 would fall in\./);
    // Sand above a dirt wall, water behind a dirt wall, lava behind a dirt wall.
    assert.match(siteNeeds(fakeBot({ set: shellAt({ '1,65,0': 'dirt', '1,66,0': 'sand' }) }).bot, feet).unsafe, /sand above 1, 65, 0/);
    assert.match(siteNeeds(fakeBot({ set: shellAt({ '-1,64,0': 'dirt', '-2,64,0': 'water' }) }).bot, feet).unsafe, /water next to -1, 64, 0 would flow in/);
    assert.match(siteNeeds(fakeBot({ set: shellAt({ '0,64,1': 'dirt', '0,64,2': 'lava' }) }).bot, feet).unsafe, /lava next to 0, 64, 1/);
    // Water next to an air cell that is only filled, not dug, is fine.
    assert.equal(siteNeeds(fakeBot({ set: shellAt({ '1,64,0': 'air', '2,64,0': 'water' }) }).bot, feet).unsafe, null);
    // chooseSite never picks an unsafe site: with gravel on its roof, the bot builds elsewhere.
    const elsewhere = chooseSite(fakeBot({ set: { '0,66,0': 'dirt', '0,67,0': 'gravel' } }).bot, 4);
    assert.ok(!elsewhere.feet.equals(feet));
});

test('D2b review 3 and 7: on a ledge a wall cell with nothing to stand on is no site; the bot picks one with support', (t) => {
    t.mock.method(console, 'log', () => {});
    // A drop to the west: the column below x = -1 is air down to y 60.
    const set = {};
    for (let x = -5; x <= -1; x++) for (let z = -5; z <= 5; z++) for (let y = 60; y < 64; y++) set[`${x},${y},${z}`] = 'air';
    const { bot } = fakeBot({ set });
    const need = siteNeeds(bot, new Vec3(0, 64, 0));
    assert.deepEqual(need.unsupported.map(key), ['-1,64,0', '-1,65,0'], 'the west lower wall has nothing to be placed against, so neither has the wall above it');
    const site = chooseSite(bot, 4);
    assert.equal(site.unsupported.length, 0);
    assert.ok(site.feet.x >= 1, `chose ${site.feet}, away from the edge`);
});

test('D2b: the site needing the fewest blocks wins; a site next to lava or with no floor is never used', (t) => {
    t.mock.method(console, 'log', () => {});
    // A stone corner 2 blocks east: its walls on two sides and its roof are already there.
    const set = {};
    for (const p of ['3,64,0', '3,65,0', '2,64,1', '2,65,1', '2,66,0']) set[p] = 'stone';
    const { bot } = fakeBot({ set });
    const site = chooseSite(bot, 4);
    assert.ok(site.feet.equals(new Vec3(2, 64, 0)), `chose ${site.feet}`);
    assert.equal(site.blocks, 4);
    assert.equal(siteNeeds(fakeBot({ set: { '1,64,0': 'lava' } }).bot, new Vec3(0, 64, 0)), null);
    assert.equal(siteNeeds(fakeBot({ set: { '0,63,0': 'air' } }).bot, new Vec3(0, 64, 0)), null);
});

test('D2b review 4: a late block update is waited for, not placed twice; a lost placement is tried once more', async (t) => {
    t.mock.method(console, 'log', () => {});
    assert.ok(LATE_UPDATE_MS >= 1158, 'longer than the slowest placement P1 measured');
    const late = fakeBot({ cobble: 2, set: shellAt({ '1,65,0': 'air', '0,65,1': 'air' }), late: { '1,65,0': 'late', '0,65,1': 'dropped' } });
    const r = await buildShelter(late.bot);
    assert.equal(r.closed, true, late.bot.output);
    assert.deepEqual(late.tries.filter(k => k === '1,65,0').length, 1, 'the late one: one try, then it showed up');
    assert.deepEqual(late.tries.filter(k => k === '0,65,1').length, 2, 'the lost one: tried again');
});

test('D2b: !buildShelter runs as an action; unstuck leaves the bot alone only while it builds at the site', async (t) => {
    t.mock.method(console, 'log', () => {});
    const cmd = getCommand('!buildShelter');
    assert.ok(cmd, 'registered');
    assert.deepEqual(Object.keys(cmd.params ?? {}), []);
    const { bot } = fakeBot();
    let label = null;
    const agent = { bot, actions: { runAction: async (l, fn) => { label = l; await fn(); return { message: bot.output, interrupted: false }; } } };
    await cmd.perform(agent);
    assert.equal(label, 'action:buildShelter');
    assert.match(bot.output, /Shelter closed at/);

    const { __modeForTest } = await import('../modes.js');
    const mode = __modeForTest('unstuck');
    const position = new Vec3(0.5, 64, 0.5);
    const a = { isIdle: () => false, actions: { currentActionLabel: 'action:buildShelter' }, bot: { entity: { position }, targetDigBlock: null, rotnStationary: true } };
    mode.prev_location = position.clone();
    mode.stuck_time = mode.max_stuck_time + 1;
    mode.last_time = Date.now() - 1000;
    await mode.update(a);
    assert.equal(mode.stuck_time, 0);
    assert.equal(mode.active, false, 'no move-away while building');

    a.bot.rotnStationary = false; // walking to the site, or any other action
    mode.prev_location = position.clone();
    mode.stuck_time = 1;
    mode.last_time = Date.now() - 1000;
    await mode.update(a);
    assert.ok(mode.stuck_time > 1, 'standing still is counted as stuck again');
});

test('#195 nit: a site the caller names is refused, not half-built, when a cell has nothing to be placed against', async (t) => {
    t.mock.method(console, 'log', () => {});
    const set = {};
    for (let x = -5; x <= -1; x++) for (let z = -5; z <= 5; z++) for (let y = 60; y < 64; y++) set[`${x},${y},${z}`] = 'air';
    const { bot, placed } = fakeBot({ set });
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0) });
    assert.equal(r.closed, false);
    assert.deepEqual(placed, []);
    assert.match(r.line, /Cannot build the shelter at 0, 64, 0: nothing to place a block against at -1, 64, 0; -1, 65, 0\./);
});

test('#204 nit 7: a mob standing in a wall cell is named, and that cell stays open', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
    bot.entities = { 1: bot.entity, 7: { name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95 } };
    const r = await buildShelter(bot);
    assert.equal(r.closed, false);
    assert.deepEqual(placed, []);
    assert.match(bot.output, /Cannot close 1, 64, 0: zombie stands in it\./);
});

test('isFalling uses rotn-data falls() (#205): soul sand (material sand) does not fall, gravel and anvils do', async () => {
    const { isFalling } = await import('./shelter.js');
    const b = (name) => ({ name, metadata: 0 });
    assert.equal(isFalling(b('gravel')), true);
    assert.equal(isFalling(b('anvil')), true);
    assert.equal(isFalling(b('soul_sand')), false, 'the material rule alone said it falls');
    assert.equal(isFalling(b('cobblestone')), false);
});

test('#204 re-review 2: only mobs and players block a cell, not dropped items, XP orbs or arrows', async () => {
    const { mobIn } = await import('./shelter.js');
    const cell = new Vec3(1, 64, 0);
    const at = new Vec3(1.5, 64, 0.5);
    const self = { type: 'player', position: new Vec3(0.5, 64, 0.5) };
    const bot = (e) => ({ entity: self, entities: { 0: self, 1: e } });
    for (const type of ['object', 'orb', 'global', 'other'])
        assert.equal(mobIn(bot({ type, name: type === 'object' ? 'item' : 'xp_orb', position: at }), cell), null, type);
    assert.equal(mobIn(bot({ type: 'mob', name: 'zombie', position: at }), cell)?.name, 'zombie');
    assert.equal(mobIn(bot({ type: 'player', username: 'JQDAW', position: at }), cell)?.username, 'JQDAW');
    assert.equal(mobIn(bot({ type: 'hostile', name: 'skeleton', position: at }), cell)?.name, 'skeleton');
});

// G3 round 2 B: at sunset the night routine said "without a pickaxe" while the bot owned a stone
// pickaxe. The real dump: the pickaxe is level 0 by either name form, and the shell blocks the bot
// used (Underground Biomes metamorphic cobble) need level 0. bot.inventory.items() covers slots
// 9-44 only: a pickaxe on the cursor (an equip cut short) or in the off hand was not seen.
test('G3 round 2 B: the real dump: a stone pickaxe is level 0; metamorphic cobble needs level 0', async () => {
    const { toolLevels } = await import('./rotn_sources.js');
    const { dumpState } = await import('./night.js');
    for (const name of ['stone_pickaxe', 'minecraft:stone_pickaxe'])
        assert.deepEqual(toolLevels({ inventory: { items: () => [{ name, count: 1, metadata: 17 }] } }, 'pickaxe'), [0], name);
    for (const meta of [0, 1, 7])
        assert.equal(dumpState({ name: 'undergroundbiomes:metamorphic_cobble', metadata: meta })?.harvestLevel, 0);
});

/**
 * Slots like mineflayer's player window: 9-44 the inventory (items()), 45 the off hand, plus the
 * cursor (selectedItem). clickWindow drops the cursor stack into a slot; moveSlotItem moves one.
 */
function slotInventory(bot, { cursor = null, offHand = null } = {}) {
    const slots = new Array(46).fill(null);
    bot.inventory.items().forEach((it, i) => { slots[9 + i] = it; });
    slots[45] = offHand;
    const inv = {
        slots, selectedItem: cursor,
        items: () => slots.slice(9, 45).filter(i => i && i.count > 0),
        firstEmptyInventorySlot: () => { const i = slots.findIndex((x, k) => k >= 9 && k < 45 && !x); return i < 0 ? null : i; },
    };
    bot.inventory = inv;
    bot.clickWindow = (slot) => { slots[slot] = inv.selectedItem; inv.selectedItem = null; return Promise.resolve(); };
    bot.moveSlotItem = (from, to) => { slots[to] = slots[from]; slots[from] = null; return Promise.resolve(); };
    return inv;
}

test('#229 review: a pickaxe on the cursor or in the off hand is moved back into the inventory first', async (t) => {
    t.mock.method(console, 'log', () => {});
    const pick = () => ({ name: 'stone_pickaxe', metadata: 3, count: 1 });
    const cursor = fakeBot({ pickaxe: false });
    const ci = slotInventory(cursor.bot, { cursor: pick() });
    assert.equal((await buildShelter(cursor.bot)).closed, true, cursor.bot.output);
    assert.equal(ci.selectedItem, null);
    assert.ok(ci.items().some(i => i.name === 'stone_pickaxe'), 'in the inventory, where allowedTool and equipForBlock look');
    assert.match(cursor.bot.output, /Moved stone_pickaxe from the cursor back into the inventory\./);

    // #614 review 1: a pickaxe in the off hand is a held pickaxe (rotn_names.carriedItems; rearmWeapon keeps it there
    // for a death): the build sees it there, and allowedTool equips it straight from the off hand; it is not moved.
    const off = fakeBot({ pickaxe: false });
    const oi = slotInventory(off.bot, { offHand: pick() });
    assert.equal((await buildShelter(off.bot)).closed, true, off.bot.output);
    assert.equal(oi.slots[45]?.name, 'stone_pickaxe');
    assert.doesNotMatch(off.bot.output, /Moved stone_pickaxe from the off hand/);
});

test('#229 review: with no pickaxe anywhere the refusal (after the resync wait) logs every place it looked', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    const none = fakeBot({ pickaxe: false });
    slotInventory(none.bot, { offHand: { name: 'torch', count: 1 } });
    await buildShelter(none.bot);
    assert.match(none.bot.output, /you could not dig out of rock walls again\. Pickaxes: inventory: none; off hand: torch; cursor: empty; held: nothing\./);
    assert.ok(lines.some(l => /^\[shelter\] pickaxe check: need level 0; inventory: none; off hand: torch/.test(l)));
});

test('G3 round 2 B: the model\'s !buildShelter is refused by day (the night routine builds at dusk); a giver\'s is obeyed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { ActionManager } = await import('../action_manager.js');
    const make = (timeOfDay, typed = 0) => {
        const { bot, placed } = fakeBot();
        Object.assign(bot, { time: { timeOfDay }, emit() {}, interrupt_code: false });
        const agent = {
            bot, control: { typed },
            clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
            requestInterrupt() {}, cleanKill() {}, history: { add() {} },
        };
        agent.actions = new ActionManager(agent);
        return { agent, placed };
    };
    const perform = getCommand('!buildShelter').perform;
    const day = make(1000);
    assert.match(await perform(day.agent), /Not building a shelter by day: the night routine builds one at dusk\./);
    assert.deepEqual(day.placed, [], 'no cobblestone spent');
    const dusk = make(12000);
    await perform(dusk.agent);
    assert.ok(dusk.placed.length > 0, 'at dusk it builds');
    const giver = make(1000, 1);
    await perform(giver.agent);
    assert.ok(giver.placed.length > 0, 'a task giver who typed it is obeyed by day');
});

// Soak 3 (rotn-v0.1.5): at 20:01:33 (dawn: the clock said day, the routine still sheltered) the
// model's !buildShelter interrupted the routine's hole three times in a second, then answered "by day".
test('soak 3: while the night routine runs (dawn gap included) the model\'s !buildShelter is refused before it interrupts anything; a giver\'s is obeyed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { ActionManager } = await import('../action_manager.js');
    const { shelterCommandRefusal } = await import('../commands/actions.js');
    const make = (timeOfDay, state, typed = 0) => {
        const { bot, placed } = fakeBot();
        Object.assign(bot, { time: { timeOfDay }, emit() {}, interrupt_code: false });
        const agent = {
            bot, control: { typed }, interrupts: 0,
            clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
            requestInterrupt() { agent.interrupts++; }, cleanKill() {}, history: { add() {} },
        };
        if (state) agent._night = { state };
        agent.actions = new ActionManager(agent);
        return { agent, placed };
    };
    const perform = getCommand('!buildShelter').perform;
    for (const state of ['building', 'inside', 'exposed']) {
        const dawn = make(23500, state); // past NIGHT_END: nightPhase says day
        // The routine's own job is running: the command must not stop it.
        let release;
        const job = dawn.agent.actions.runAction('action:digPit', () => new Promise(r => { release = r; }));
        const said = await perform(dawn.agent);
        assert.match(said, new RegExp(`^Not building a shelter now: the night routine is seeing to it \\(${state}\\) until full day, and this would interrupt it\\.`));
        assert.equal(dawn.agent.interrupts, 0, 'the routine\'s job was not interrupted');
        assert.equal(dawn.agent.actions.currentActionLabel, 'action:digPit');
        assert.deepEqual(dawn.placed, []);
        release(); await job;
    }
    const night = make(18000, 'building');
    assert.match(shelterCommandRefusal(night.agent), /night routine is seeing to it \(building\)/, 'at night too');
    const day = make(1000, 'day');
    assert.match(await perform(day.agent), /^Not building a shelter by day: the night routine builds one at dusk\./);
    assert.equal(day.agent.interrupts, 0, 'by day the refusal interrupts nothing either');
    const giver = make(23500, 'building', 1);
    assert.equal(shelterCommandRefusal(giver.agent), null);
    await perform(giver.agent);
    assert.ok(giver.placed.length > 0, 'a task giver who typed it is obeyed while the routine runs');
    const dusk = make(12000, 'day');
    await perform(dusk.agent);
    assert.ok(dusk.placed.length > 0, 'at dusk before the routine starts, the model\'s builds');
});

// #229 review 2: with a chest or table open, clickWindow acts on that window and the cursor is its
// selectedItem. stowCarried puts that stack into the window's inventory part, closes the window
// (closing a 1.12 container throws a cursor stack on the ground), and bounds each click.
function openWindow(bot, inv, { cursor = null, freeSlot = 54 } = {}) {
    const win = { selectedItem: cursor, firstEmptyInventorySlot: () => freeSlot, dropped: [] };
    bot.currentWindow = win;
    const playerClick = bot.clickWindow;
    bot.clickWindow = (slot, ...rest) => {
        if (bot.currentWindow !== win) return playerClick(slot, ...rest);
        // a chest window's slot 54 is the player's first inventory slot
        const free = inv.firstEmptyInventorySlot();
        inv.slots[free] = win.selectedItem; win.selectedItem = null;
        return Promise.resolve();
    };
    bot.closeWindow = (w) => { if (w.selectedItem) w.dropped.push(w.selectedItem); bot.currentWindow = null; };
    return win;
}

test('#229 review 2: an open chest with the pickaxe on its cursor: put down, the chest closed, nothing dropped', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot } = fakeBot({ pickaxe: false });
    const inv = slotInventory(bot);
    const win = openWindow(bot, inv, { cursor: { name: 'stone_pickaxe', metadata: 0, count: 1 } });
    assert.equal((await buildShelter(bot)).closed, true, bot.output);
    assert.equal(bot.currentWindow, null, 'the chest was closed');
    assert.deepEqual(win.dropped, [], 'nothing thrown on the ground');
    assert.ok(inv.items().some(i => i.name === 'stone_pickaxe'));
});

test('#229 review 2: with no free slot the open window is left open (closing would drop the stack)', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { stowCarried } = await import('./rotn_sources.js');
    const { bot } = fakeBot({ pickaxe: false });
    const inv = slotInventory(bot);
    const win = openWindow(bot, inv, { cursor: { name: 'stone_pickaxe', count: 1 }, freeSlot: null });
    assert.deepEqual(await stowCarried(bot, () => true, { resyncMs: 0 }), []);
    assert.equal(bot.currentWindow, win);
    assert.deepEqual(win.dropped, []);
});

test('#229 review 2: a click the server never answers ends at STOW_CLICK_MS; no hang', { timeout: 5000 }, async (t) => {
    const warns = [];
    t.mock.method(console, 'warn', (...a) => warns.push(a.join(' ')));
    const { stowCarried } = await import('./rotn_sources.js');
    const { bot } = fakeBot({ pickaxe: false });
    slotInventory(bot, { offHand: { name: 'stone_pickaxe', count: 1 } });
    bot.moveSlotItem = () => new Promise(() => {}); // never answered
    const t0 = Date.now();
    assert.deepEqual(await stowCarried(bot, () => true, { resyncMs: 0, clickMs: 200 }), []);
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
    assert.ok(warns.some(w => /moving the off-hand stack got no answer within 0\.2 s/.test(w)));
});

// G3 round 6 B (the lead): at dusk the shelter was refused three times, "needs 9 sturdy blocks
// (cobblestone or stone); you have 0", while the bot held 11 undergroundbiomes:metamorphic_cobble:6
// (soapstone cobble, hardness 1.2 in the dump: under the old 1.5), 44 rocks and 32 dirt piles. A
// zombie killed it; after the respawn (no pickaxe, nothing held) the refusal was "without a pickaxe".
const SOAP = { name: 'undergroundbiomes:metamorphic_cobble', metadata: 6 };
const ROCK = { name: 'pyrotech_compat:rock_metamorphic', metadata: 6 };
const PILE = { name: 'betterwithmods:dirt_pile', metadata: 0 };
const DIRT = { name: 'dirt', metadata: 0 };
const n = (stack, count) => ({ ...stack, count });
const total = (stacks) => stacks.reduce((k, i) => k + i.count, 0);

/** Crafting as the server would: 4 rocks make a soapstone cobble, 4 dirt piles a dirt block. */
function fakeCraft(items) {
    const calls = [];
    const craft = (bot, name, want) => {
        calls.push([name, want]);
        const [from, to] = name === 'cobblestone' ? [ROCK, SOAP] : name === 'dirt:0' ? [PILE, DIRT] : [null, null];
        const stack = from && items.find(i => i.name === from.name && i.count >= 4);
        if (!stack) return Promise.resolve(false);
        const made = Math.min(want, Math.floor(stack.count / 4));
        stack.count -= 4 * made;
        items.push(n(to, made));
        return Promise.resolve(made > 0);
    };
    return { craft, calls };
}

test('G3 round 6 B: every cobblestone and stone in the rotn-data ores is sturdy (soapstone cobble too); dirt is the fallback, not sturdy', async () => {
    const { isSturdy, isSoftWall } = await import('./night.js');
    const { loadRotnData, PACK_VERSION, WILDCARD_META } = await import('../../../packages/rotn-data/index.js');
    const data = loadRotnData(PACK_VERSION);
    let members = 0;
    for (const ore of ['cobblestone', 'stone']) {
        for (const m of data.oreDict(ore)) {
            const metadata = m.meta === WILDCARD_META ? 0 : m.meta;
            assert.ok(isSturdy({ name: m.name, metadata }), `${ore}: ${m.name}:${m.meta}`);
            members++;
        }
    }
    assert.ok(members >= 50, `${members} ore members`);
    for (const b of [SOAP, { name: 'contenttweaker:chalk_cobble', metadata: 0 }, { name: 'undergroundbiomes:sedimentary_stone', metadata: 3 }])
        assert.equal(isSturdy(b), true, b.name);
    for (const name of ['dirt', 'grass', 'planks', 'log', 'stone_slab', 'netherrack', 'sand', 'gravel'])
        assert.equal(isSturdy({ name, metadata: 0 }), false, name);
    assert.equal(isSoftWall(DIRT), true);
    for (const name of ['grass', 'sand', 'cobblestone', 'planks']) assert.equal(isSoftWall({ name, metadata: 0 }), false, name);
    const { bot } = fakeBot({ cobble: 0, items: [n(SOAP, 11), n(ROCK, 44), n(PILE, 32)] });
    assert.equal(total(shelterItems(bot)), 11, 'the 11 soapstone cobble count; rocks and piles do not');
});

test('G3 round 6 B replay: 11 soapstone cobble, 44 rocks, 32 dirt piles and a stone pickaxe close the shelter', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, items, world } = fakeBot({ cobble: 0, items: [n(SOAP, 11), n(ROCK, 44), n(PILE, 32)] });
    const { craft, calls } = fakeCraft(items);
    const r = await buildShelter(bot, { craft });
    assert.equal(r.closed, true, bot.output);
    assert.equal(r.placed, 10);
    assert.equal(r.soft, 0);
    assert.deepEqual(calls, [], 'enough already: nothing crafted');
    assert.deepEqual(world.get('0,66,0'), SOAP, 'the roof is soapstone cobble');
});

test('G3 round 6 B: too few sturdy blocks: cobblestone is made from the rocks held first', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, items } = fakeBot({ cobble: 0, items: [n(SOAP, 3), n(ROCK, 44)] });
    const { craft, calls } = fakeCraft(items);
    const r = await buildShelter(bot, { craft });
    assert.deepEqual(calls, [['cobblestone', 7]]);
    assert.equal(r.closed, true, bot.output);
    assert.equal(r.soft, 0);
    assert.match(bot.output, /The shelter needs 7 more sturdy blocks: making cobblestone from your rocks\./);
});

test('G3 round 6 B: still too few: dirt is the fallback (made from dirt piles), sturdy blocks placed first', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, items, world } = fakeBot({ cobble: 0, items: [n(SOAP, 4), n(PILE, 32)] });
    const { craft, calls } = fakeCraft(items);
    const r = await buildShelter(bot, { craft });
    // Round 9 B (fix d): after it closes, the last 8 piles make 2 dirt kept for repairs.
    assert.deepEqual(calls, [['dirt:0', 6], ['dirt:0', 2]], 'no rocks: no cobblestone; 6 dirt from 24 piles, then the spare (as many as the piles make)');
    assert.match(bot.output, /Keeping 4 dirt for repairs: making 2 dirt:0 from your betterwithmods:dirt_pile \(4 each\)\./);
    assert.match(bot.output, /The shelter needs 6 more blocks: making 6 dirt:0 from your betterwithmods:dirt_pile \(4 each\)\./);
    assert.equal(r.closed, true, bot.output);
    assert.equal(r.soft, 5, 'the roof prop is outside the shell');
    assert.equal([...world.values()].filter(v => v?.name === SOAP.name).length, 4, 'all 4 sturdy blocks are in the walls');
    assert.match(bot.output, /Building the shelter with dirt too; mobs can dig through dirt\./);
    assert.match(bot.output, /Shelter closed at 0, 64, 0: placed 10 blocks\. 5 of its walls and roof are dirt, which mobs can dig through\./);

    const short = fakeBot({ cobble: 4, items: [n(DIRT, 2)] });
    const s = await buildShelter(short.bot, { craft: fakeCraft(short.items).craft });
    assert.equal(s.closed, false);
    assert.deepEqual(short.placed, []);
    assert.match(short.bot.output, /A shelter at 0, 64, 0 needs 10 sturdy blocks \(cobblestone or stone\); you have 4\. And a shelter with dirt needs 10 blocks, and you have 6\./);
});

test('G3 round 6 B: after a death (no pickaxe) a dirt shelter, dug out by hand, is built; with nothing held the refusal says what is missing', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, items, world } = fakeBot({ cobble: 10, pickaxe: false, items: [n(DIRT, 12)] });
    const r = await buildShelter(bot, { craft: fakeCraft(items).craft });
    assert.equal(r.closed, true, bot.output);
    assert.equal(r.soft, 9, '9 shell cells; the roof prop is the 10th block');
    assert.equal(items.find(i => i.name === 'cobblestone').count, 10, 'no cobblestone: it could not be dug out by hand');
    assert.ok([...world.values()].every(v => v?.name === 'dirt'), 'only dirt placed');
    assert.match(bot.output, /Building the shelter with dirt too \(no pickaxe: dirt can be dug out by hand\); mobs can dig through dirt\./);

    const none = fakeBot({ cobble: 0, pickaxe: false });
    const s = await buildShelter(none.bot, { craft: fakeCraft(none.items).craft });
    assert.equal(s.closed, false);
    assert.match(none.bot.output, /Not building a shelter at 0, 64, 0: you have 0 dirt and 0 dirt piles, and a dirt shelter needs 10 dirt \(40 dirt piles: 4 piles make 1 dirt, which the shelter crafts itself\)\. Dig dirt or grass by hand with !collectBlocks\("betterwithmods:dirt_pile", 40\); not with a flint, bone or iron shovel, which gets the dirt block instead\. Without a pickaxe only dirt will do: you could not dig out of rock walls again\. Pickaxes: inventory: none; off hand: empty; cursor: empty; held: nothing\./);
});

test('G3 round 6 B: without a pickaxe a site with no side to dig out by hand is not used', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { isWall } = await import('./night.js');
    // Stone walls all round, the roof open: one block would close it, but only a pickaxe gets out.
    const set = {};
    for (const [x, z] of SIDES) { set[`${x},64,${z}`] = 'stone'; set[`${x},65,${z}`] = 'stone'; }
    const stone = fakeBot({ cobble: 0, pickaxe: false, set, items: [n(DIRT, 5)] });
    assert.equal(siteNeeds(stone.bot, new Vec3(0, 64, 0), { accept: isWall }).handExit, false);
    assert.equal(siteNeeds(fakeBot().bot, new Vec3(0, 64, 0), { accept: isWall }).handExit, true, 'open ground: every side will be dirt');
    const r = await buildShelter(stone.bot, { radius: 0, craft: fakeCraft(stone.items).craft });
    assert.equal(r.closed, false);
    assert.deepEqual(stone.placed, []);
    assert.match(stone.bot.output, /without a pickaxe you could not dig out of it again\..*the dirt fallback does not fit here either \(Found no place for a shelter within 0 blocks \(.*and a side you can dig out by hand\)\. Refused: .*no side to dig out by hand 1; at 0, 64, 0, on dirt\)\./);
});

// #284 review.
test('#284 review 3: with no pickaxe, a failed sturdy-site search does not refuse before the dirt-wall search', async (t) => {
    t.mock.method(console, 'log', () => {});
    // Dirt walls to the east under gravel: the sturdy search would dig them (unsafe), so it finds
    // no site; the dirt search keeps them, digs nothing and closes the rest with dirt.
    const set = { '1,64,0': 'dirt', '1,65,0': 'dirt', '1,66,0': 'gravel' };
    const { bot, items, dug } = fakeBot({ cobble: 0, pickaxe: false, set, items: [n(DIRT, 10)] });
    assert.equal(chooseSite(bot, 0), null, 'the sturdy search finds nothing');
    const r = await buildShelter(bot, { radius: 0, craft: fakeCraft(items).craft });
    assert.equal(r.closed, true, bot.output);
    assert.deepEqual(dug, [], 'the dirt under the gravel stays');
    assert.equal(bot.blockAt(new Vec3(1, 66, 0)).name, 'gravel');

    // With nothing to build from, the refusal names the sturdy problem, the pickaxe and the dirt.
    const none = fakeBot({ cobble: 0, pickaxe: false, set });
    await buildShelter(none.bot, { radius: 0, craft: fakeCraft(none.items).craft });
    assert.match(none.bot.output, /Not building a shelter: Found no place for a shelter within 0 blocks \(.*\)\. Refused: .*would fall in 1; at 0, 64, 0, on dirt\. Without a pickaxe only dirt would do \(Pickaxes: .*\), but a shelter with dirt needs \d+ blocks, and you have 0 dirt\./);
});

test('#284 nit: each kind of dirt pile is crafted by its own recipe (rotn-data): BWM piles make dirt, loamy piles Biomes O\' Plenty dirt', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { dirtPileRecipes, placeableDirt } = await import('./night.js');
    const byPile = Object.fromEntries(dirtPileRecipes().map(r => [r.name, `${r.gives.name}:${r.gives.meta}`]));
    assert.equal(byPile['betterwithmods:dirt_pile'], 'minecraft:dirt:0');
    assert.equal(byPile['contenttweaker:loamy_dirt_pile'], 'biomesoplenty:dirt:0');
    assert.equal(placeableDirt([n(PILE, 9), { name: 'contenttweaker:loamy_dirt_pile', metadata: 0, count: 4 }, n(DIRT, 1)]), 4, '2 + 1 from piles, 1 held');

    const calls = [];
    const { bot } = fakeBot({ cobble: 0, items: [{ name: 'contenttweaker:loamy_dirt_pile', metadata: 0, count: 40 }] });
    await buildShelter(bot, { craft: (b, name, k) => { calls.push([name, k]); return Promise.resolve(false); } });
    assert.deepEqual(calls, [['biomesoplenty:dirt:0', 10]], 'not minecraft:dirt, which loamy piles do not make');
});

// G3 round 7 B: the shelter the bot is in is judged by what really harms or blocks it.
test('G3 round 7 B: siteProblem names what is where; in the shelter the bot is in, only fire, lava or a solid block in its cells counts, and a repair goes on past a carpet', async (t) => {
    t.mock.method(console, 'log', () => {});
    const feet = new Vec3(0, 64, 0);
    const problem = (set, occupied) => siteProblem(fakeBot({ set: shellAt(set) }).bot, feet, { occupied })?.text ?? null;
    // A new site needs the space free; the shelter the bot is in does not mind harmless blocks.
    assert.equal(problem({ '0,64,0': 'carpet' }, false), 'carpet at 0, 64, 0 (the 1x2 space is not free)');
    assert.equal(problem({ '0,64,0': 'carpet' }, true), null);
    assert.equal(problem({ '0,65,0': 'snow_layer' }, true), null);
    assert.equal(problem({ '0,65,0': 'torch' }, true), null);
    assert.equal(problem({ '0,64,0': 'water' }, true), null, 'water at its feet');
    // #296 review 1: a liquid at head height drowns the bot; lava counts anywhere.
    assert.equal(problem({ '0,65,0': 'water' }, true), 'water at 0, 65, 0 (a liquid at head height: the bot would drown)');
    assert.equal(problem({ '0,65,0': 'flowing_water' }, true), 'flowing_water at 0, 65, 0 (a liquid at head height: the bot would drown)');
    assert.equal(problem({ '0,64,0': 'lava' }, true), 'lava at 0, 64, 0 (lava in the 1x2 space)');
    assert.equal(problem({ '0,65,0': 'flowing_lava' }, true), 'flowing_lava at 0, 65, 0 (lava in the 1x2 space)');
    assert.equal(problem({ '0,63,0': 'air' }, true), null, 'the floor: when it goes, the bot falls out of the shelter');
    assert.equal(problem({ '0,63,0': 'air' }, false), 'air at 0, 63, 0 (the floor is not a solid full block, or is part of a tree)');
    // What does count, by name and place.
    assert.equal(problem({ '0,65,0': 'cobblestone' }, true), 'cobblestone at 0, 65, 0 (a solid block in the 1x2 space)');
    assert.equal(problem({ '0,64,0': 'fire' }, true), 'fire at 0, 64, 0 (fire in the 1x2 space)');
    assert.equal(problem({ '1,65,0': 'lava' }, true), 'lava at 1, 65, 0 (lava in the walls or roof)');
    assert.equal(problem({ '0,66,0': 'flowing_lava' }, false), 'flowing_lava at 0, 66, 0 (lava in the walls or roof)');
    // A block whose name only holds "fire" (every iceandfire: block) is no hazard (rotn-data material).
    assert.equal(problem({ '1,64,0': 'iceandfire:chared_stone', '0,66,0': 'iceandfire:dragonforge_fire_brick' }, false), null);
    assert.equal(siteNeeds(fakeBot({ set: shellAt({ '1,64,0': 'iceandfire:chared_stone' }) }).bot, feet).todo.length, 0, 'and it is a sturdy wall');

    // The repair of the shelter the bot is in: a carpet at its feet, a hole in a wall.
    const { bot, placed } = fakeBot({ cobble: 2, set: shellAt({ '0,64,0': 'carpet', '1,65,0': 'air' }) });
    const r = await buildShelter(bot, { site: feet, keepSoft: true });
    assert.equal(r.closed, true, bot.output);
    assert.deepEqual(placed, ['1,65,0']);
    // A solid block in its cells: the refusal says what and where.
    const blocked = fakeBot({ cobble: 2, set: shellAt({ '0,65,0': 'cobblestone', '1,65,0': 'air' }) });
    const b = await buildShelter(blocked.bot, { site: feet, keepSoft: true });
    assert.equal(b.closed, false);
    assert.match(blocked.bot.output, /Cannot repair the shelter at 0, 64, 0: cobblestone at 0, 65, 0 \(a solid block in the 1x2 space\)\./);
});

// ---- G3 round 9 batch B, fix (d): a repair only places; a mob in the opening is hit out of it ----
// At 13:35:22 a digging zombie opened one side of the dirt shelter (Epic Siege Mod). The repair began
// with "crafting..." (driver.log 473: no dirt left, only 356 piles), and the zombie came in first.

test('round 9 B (d): a dirt shelter keeps SHELTER_SPARE.dirt dirt for repairs; a repair places before any craft', async (t) => {
    t.mock.method(console, 'log', () => {});
    // Round 9 B at dusk: no pickaxe, no dirt, 356 dirt piles.
    const { bot, items, world } = fakeBot({ cobble: 0, pickaxe: false, items: [n(PILE, 356)] });
    const events = [];
    const { craft, calls } = fakeCraft(items);
    const logged = (name, want) => { events.push(`craft ${want}`); return craft(bot, name, want); };
    const place = bot.placeBlock;
    bot.placeBlock = (ref, face) => { events.push('place'); return place(ref, face); };
    const dirtHeld = () => total(items.filter(i => i.name === 'dirt'));

    const r = await buildShelter(bot, { craft: (b, name, want) => logged(name, want) });
    assert.equal(r.closed, true, bot.output);
    assert.equal(SHELTER_SPARE.dirt, 4);
    assert.ok(dirtHeld() >= SHELTER_SPARE.dirt, `dirt kept for repairs: ${dirtHeld()}`);
    assert.match(bot.output, /Keeping 4 dirt for repairs: making 4 dirt:0 from your betterwithmods:dirt_pile \(4 each\)\./);
    assert.equal(calls.length, 2, 'the build, then the spare');

    // The zombie digs the east side (both cells). The repair places at once, then tops the spare up.
    world.set('1,64,0', 'air'); world.set('1,65,0', 'air');
    events.length = 0;
    const repair = await buildShelter(bot, { site: r.feet, keepSoft: true, craft: (b, name, want) => logged(name, want) });
    assert.equal(repair.closed, true, bot.output);
    assert.deepEqual(events, ['place', 'place', 'craft 2'], 'no craft before the two placements');
    assert.ok(dirtHeld() >= SHELTER_SPARE.dirt);
});

test('round 9 B (d): a mob standing in the opening is hit (in place) until it leaves the cell, then the cell is closed; a player is never hit', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    Object.assign(SHELTER_GAP, { swingMs: 10 });
    t.after(() => Object.assign(SHELTER_GAP, saved));
    const { bot, placed } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
    const zombie = { name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95 };
    bot.entities = { 1: bot.entity, 7: zombie };
    const hits = [];
    bot.attack = (e) => { hits.push(e.name); if (hits.length === 2) zombie.position = new Vec3(3.5, 64, 0.5); }; // knocked back
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.deepEqual(hits, ['zombie', 'zombie']);
    assert.equal(r.closed, true, bot.output);
    assert.deepEqual(placed, ['1,64,0']);

    const p = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
    p.bot.entities = { 1: p.bot.entity, 8: { name: 'player', username: 'giver', type: 'player', position: new Vec3(1.5, 64, 0.5), height: 1.8 } };
    const struck = [];
    p.bot.attack = (e) => struck.push(e.name);
    const q = await buildShelter(p.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.deepEqual(struck, [], 'a player is never hit');
    assert.equal(q.closed, false);
    assert.match(p.bot.output, /Cannot close 1, 64, 0: player stands in it\./);
});

// Better Combat plan step 2 (#521, /home/rv/net-forge-bc-plan.md): bot.attack resolves
// { sent, path, waitedMs, reason }; sent false when a newer call replaced it. hitOutOf did not await
// it and counted every call in noHurtHits, and slept a fixed 600 ms.
test('#521: hitOutOf awaits bot.attack, counts only the swings that went out (noHurtHits), stops after SHELTER_GAP.unsentMax unsent in a row, and paces by bot.forge.attackCooldownTicks()', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    t.after(() => Object.assign(SHELTER_GAP, saved));
    assert.equal(SHELTER_GAP.unsentMax, 3);
    const run = async (results, gap = { swingMs: 5 }) => {
        Object.assign(SHELTER_GAP, saved, { noHurtHits: 2, maxMs: 3000 }, gap);
        const { bot } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
        const zombie = { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 20 }; // not hurt
        bot.entities = { 1: bot.entity, 7: zombie };
        const tries = [];
        bot.forge = { bcAttack: { enabled: true }, attackCooldownTicks: () => 2 }; // bc_attack on (g): 100 ms
        bot.attack = () => { tries.push(Date.now()); const r = results[tries.length - 1] ?? { sent: true, path: 'bettercombat' }; return Promise.resolve(r); };
        await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
        return tries;
    };
    const replaced = { sent: false, path: null, waitedMs: 0, reason: 'replaced' };
    // Two replaced, then two that went out: noHurtHits (2) counts only those two.
    assert.equal((await run([replaced, replaced])).length, 4, 'two unsent, then two sent hits that did not hurt it');
    // Never sent: unsentMax tries, not noHurtHits.
    assert.equal((await run([replaced, replaced, replaced, replaced, replaced])).length, 3);
    // Mineflayer's own bot.attack returns nothing: every call counts, as before.
    assert.equal((await run([undefined, undefined, undefined])).length, 2);
    // swingMs null: the gap is Better Combat's cooldown for the held item (2 ticks here), not 600 ms.
    const paced = await run([], { swingMs: null });
    assert.equal(paced.length, 2);
    const gap = paced[1] - paced[0];
    assert.ok(gap >= 90 && gap < 450, `paced by attackCooldownTicks: ${gap} ms`);
});

test('#532 review: hitOutOf stops at once on reason "ended", and does not count a hit that resolves past maxMs (a Better Combat wait)', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    t.after(() => Object.assign(SHELTER_GAP, saved));
    const run = async (attack, gap) => {
        Object.assign(SHELTER_GAP, saved, { swingMs: 5, noHurtHits: 6 }, gap);
        const { bot } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
        const zombie = { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 20 };
        bot.entities = { 1: bot.entity, 7: zombie };
        let tries = 0;
        bot.attack = () => { tries++; return attack(); };
        await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
        return { tries, output: bot.output };
    };
    const ended = await run(() => Promise.resolve({ sent: false, path: null, waitedMs: 0, reason: 'ended' }), { maxMs: 3000 });
    assert.equal(ended.tries, 1, 'not retried');
    assert.match(ended.output, /1, 64, 0: a zombie stands in it\)/, 'no hits counted');
    const late = await run(() => new Promise(r => setTimeout(() => r({ sent: true, path: 'bettercombat', waitedMs: 120 }), 120)), { maxMs: 60 });
    assert.equal(late.tries, 1);
    assert.match(late.output, /1, 64, 0: a zombie stands in it\)/, 'the late hit is not counted');
});

test('#532 re-review nit 3: hitOutOf cancels a hit still waiting for its cooldown at maxMs (bot.forge.cancelAttack): it never goes out and is not counted', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    t.after(() => Object.assign(SHELTER_GAP, saved));
    Object.assign(SHELTER_GAP, { swingMs: 5, maxMs: 200 });
    const { bot } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
    const zombie = { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 20 };
    bot.entities = { 1: bot.entity, 7: zombie };
    const sent = [], cancelled = [];
    let pending = null;
    bot.attack = () => new Promise(resolve => {
        const timer = setTimeout(() => { pending = null; sent.push(Date.now()); resolve({ sent: true, path: 'bettercombat', waitedMs: 2500 }); }, 2500);
        pending = { resolve, timer, since: Date.now() };
    });
    bot.forge = { cancelAttack: (reason) => { if (!pending) return false; clearTimeout(pending.timer); cancelled.push({ reason, afterMs: Date.now() - pending.since }); pending.resolve({ sent: false, path: null, waitedMs: 0, reason }); pending = null; return true; } };
    await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    await new Promise(r => setTimeout(r, 2600));
    assert.deepEqual(cancelled.map(c => c.reason), ['maxMs']);
    assert.ok(cancelled[0].afterMs < 800, `cancelled within a poll of maxMs (200 ms), not a cooldown later: ${cancelled[0].afterMs} ms`);
    assert.deepEqual(sent, [], 'the waiting hit never went out');
    assert.match(bot.output, /1, 64, 0: a zombie stands in it\)/, 'no hit counted');
});

test('(g) 3: hitOutOf waits on "sight" or "reach" (not an unsent hit), and gives up on the cell after SHELTER_GAP.blockedMs of only those, saying why', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    t.after(() => Object.assign(SHELTER_GAP, saved));
    const run = async (results) => {
        Object.assign(SHELTER_GAP, saved, { swingMs: 5, blockedWaitMs: 50, blockedMs: 600 });
        const { bot } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
        const zombie = { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95 };
        bot.entities = { 1: bot.entity, 7: zombie };
        let tries = 0;
        bot.attack = () => { const r = results(tries++); if (r.sent) zombie.position = new Vec3(3.5, 64, 0.5); return Promise.resolve(r); }; // a hit knocks it out
        const out = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
        return { tries, out, output: bot.output };
    };
    const sight = { sent: false, path: null, waitedMs: 0, reason: 'sight' };
    const later = await run((n) => (n < 5 ? sight : { sent: true }));
    assert.equal(later.tries, 6, 'more than unsentMax (3) looks');
    assert.equal(later.out.closed, true, later.output);
    const never = await run(() => sight);
    assert.ok(never.tries > SHELTER_GAP.unsentMax + 3, `${never.tries} looks`);
    assert.match(never.output, /Cannot hit the zombie in 1, 64, 0: out of sight for 0\.6 s\./);
    assert.equal(never.out.closed, false);
});

test('#333 review, soak 5: a mob rotn-data says to leave alone (a wolf, a polar bear, an enderman) or not to fight (a troll, a creeper, a skeleton) is not hit out of the opening', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    Object.assign(SHELTER_GAP, { swingMs: 10 });
    t.after(() => Object.assign(SHELTER_GAP, saved));
    // Soak 5 (00:46, the troll): nor a mob to avoid, keep away from or take cover from (threats.shelterTarget).
    for (const name of ['wolf', 'polar_bear', 'enderman', 'iceandfire:if_troll', 'creeper', 'skeleton']) {
        const w = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
        w.bot.entities = { 1: w.bot.entity, 9: { name, type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.4 } };
        const struck = [];
        w.bot.attack = (e) => struck.push(e.name);
        const r = await buildShelter(w.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
        assert.deepEqual(struck, [], `${name}: not hit`);
        assert.equal(r.closed, false);
        assert.match(w.bot.output, new RegExp(`Cannot close 1, 64, 0: ${name} stands in it\\.`));
    }
});

// ---- G3 round 9 batch B, fix (f): the refusal leads with what is really missing ----
// After the night-time death (all 356 dirt piles left at the death spot) the refusal began "without
// a pickaxe you could not dig out of it again" (driver.log 501, 574); the model went for mossy
// cobblestone (558), which it cannot break by hand. The real shortage was dirt.

test('round 9 B (f): with no pickaxe and too little dirt the refusal leads with the dirt it lacks and how to get it', async (t) => {
    t.mock.method(console, 'log', () => {});
    const none = fakeBot({ cobble: 0, pickaxe: false });
    const r = await buildShelter(none.bot, { craft: fakeCraft(none.items).craft });
    assert.equal(r.closed, false);
    assert.match(none.bot.output, /^Not building a shelter at 0, 64, 0: you have 0 dirt and 0 dirt piles, and a dirt shelter needs 10 dirt \(40 dirt piles: 4 piles make 1 dirt, which the shelter crafts itself\)\. Dig dirt or grass by hand with !collectBlocks\("betterwithmods:dirt_pile", 40\);/m);
    assert.match(none.bot.output, /Without a pickaxe only dirt will do: you could not dig out of rock walls again\. Pickaxes: inventory: none; off hand: empty; cursor: empty; held: nothing\./);

    // Some dirt and piles: what is held after crafting what the piles make.
    const some = fakeBot({ cobble: 0, pickaxe: false, items: [n(DIRT, 3), n(PILE, 10)] });
    await buildShelter(some.bot, { craft: fakeCraft(some.items).craft });
    assert.match(some.bot.output, /^Not building a shelter at 0, 64, 0: you have 5 dirt and 2 dirt piles, and a dirt shelter needs 10 dirt \(40 dirt piles/m);
    // #336 review: the piles still needed: (10 - 5) x 4 - 2 held = 18.
    assert.match(some.bot.output, /!collectBlocks\("betterwithmods:dirt_pile", 18\)/);
});

// Gate2 B (g3b-20261108-gate2, 00:19:39): 10 s after "in the shelter at -74, 60, -67" the bot was
// at y 59 and built again one block lower. A new site's floor must be a firm full block, and the
// build waits for the bot to rest on that floor before it builds and before it says closed.
test('gate2 B: a new site\'s floor must be a full-height block and no tree part (leaves, a branch, a trunk shell); a slab-floored cell is passed over', (t) => {
    t.mock.method(console, 'log', () => {});
    const feet = new Vec3(0, 64, 0);
    const problem = (floor) => siteProblem(fakeBot({ set: { '0,63,0': floor } }).bot, feet)?.text ?? null;
    const why = '(the floor is not a solid full block, or is part of a tree)';
    // By the collision shape's height (#381 review 3): a bottom slab 0.5, farmland and a grass path
    // 0.9375, soul sand 0.875 (a full cube to the game); and no tree part.
    for (const floor of ['stone_slab', 'farmland', 'grass_path', 'soul_sand', 'leaves', 'dynamictrees:oakbranch', 'dynamictrees:trunkshell'])
        assert.equal(problem(floor), `${floor} at 0, 63, 0 ${why}`, floor);
    // Full height: glass (not a full cube to the game) and a top slab are fine.
    for (const floor of ['dirt', 'stone', 'cobblestone', 'glass', { name: 'stone_slab', metadata: 8 }, { name: 'undergroundbiomes:metamorphic_cobble', metadata: 6 }, 'dynamictrees:rootydirt'])
        assert.equal(problem(floor), null, JSON.stringify(floor));
    // A block rotn-data does not know: mineflayer's shapes, else a solid block counts as full.
    assert.equal(firmFloor({ name: 'mod:half', metadata: 0, boundingBox: 'block', shapes: [[0, 0, 0, 1, 0.5, 1]] }), false);
    assert.equal(firmFloor({ name: 'mod:whole', metadata: 0, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }), true);
    assert.equal(firmFloor({ name: 'mod:unknown', metadata: 0, boundingBox: 'block' }), true);
    // The shelter the bot is in is not judged by its floor (when it goes, the bot falls out).
    assert.equal(siteProblem(fakeBot({ set: { '0,63,0': 'stone_slab' } }).bot, feet, { occupied: true }), null);
    // A slab under the bot's own cell: the site chosen is another cell, on dirt.
    const site = chooseSite(fakeBot({ set: { '0,63,0': 'stone_slab' } }).bot);
    assert.ok(site && !site.feet.equals(feet), `chose ${site?.feet}`);
    assert.equal(fakeBot().bot.blockAt(site.feet.offset(0, -1, 0)).name, 'dirt');
});

test('gate2 B: a bot not at rest on the site\'s floor (bobbing or mid-jump one block up) builds nothing; one that lands within SETTLE.maxMs closes the shelter', async (t) => {
    t.mock.method(console, 'log', () => {});
    assert.ok(SETTLE.maxMs <= 2000, 'a short wait');
    // The client sees a block at 0 64 0 and the bot above it at y 65.4, in the air. The block was
    // not really there (the server's update comes 300 ms later): the bot drops to y 64. Built on
    // at once, the walls would be at y 65-66, one block too high.
    // A cobblestone shell is ready around 0 65 0 but for its east side (over a block) and roof: the cheapest site.
    const raised = { '0,64,0': 'cobblestone', '1,64,0': 'cobblestone', '-1,65,0': 'cobblestone', '-1,66,0': 'cobblestone', '0,65,1': 'cobblestone', '0,66,1': 'cobblestone', '0,65,-1': 'cobblestone', '0,66,-1': 'cobblestone' };
    const ghost = fakeBot({ set: { ...raised }, at: new Vec3(0.5, 65.4, 0.5) });
    ghost.bot.entity.onGround = false;
    setTimeout(() => {
        ghost.world.set('0,64,0', 'air');
        Object.assign(ghost.bot.entity, { position: new Vec3(0.5, 64, 0.5), onGround: true });
    }, 300);
    const r = await buildShelter(ghost.bot);
    assert.equal(r.closed, false);
    assert.equal(r.unsettled, true, 'the night routine re-plans it at once, uncounted (#381 review 2)');
    assert.deepEqual(ghost.placed, [], 'no wall placed one block too high');
    assert.ok(r.feet.equals(new Vec3(0, 65, 0)), `the site it chose: ${r.feet}`);
    assert.match(r.line, /^Not building the shelter at 0, 65, 0: you are not standing on its floor \(at 0\.50, 64\.00, 0\.50 \(on the ground\)\)\.$/);
    // The next try, from where it is now, closes at y 64.
    const again = await buildShelter(ghost.bot);
    assert.equal(again.closed, true, again.line);
    assert.ok(again.feet.equals(new Vec3(0, 64, 0)));

    // Mid-jump over a real block: it lands on it within the wait, and the shelter closes there.
    const jump = fakeBot({ set: { ...raised }, at: new Vec3(0.5, 65.4, 0.5) });
    jump.bot.entity.onGround = false;
    setTimeout(() => Object.assign(jump.bot.entity, { position: new Vec3(0.5, 65, 0.5), onGround: true }), 200);
    const landed = await buildShelter(jump.bot);
    assert.equal(landed.closed, true, landed.line);
    assert.ok(landed.feet.equals(new Vec3(0, 65, 0)));
    assert.match(landed.line, /^Shelter closed at 0, 65, 0/);
});

test('gate2 B: a shelter whose walls are up is not reported closed while the bot is not on its floor', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot();
    // The floor goes while the walls go up (the bot is knocked or falls): it is not closed.
    const place = bot.placeBlock;
    bot.placeBlock = async (ref, face) => {
        await place(ref, face);
        if (placed.at(-1) === '0,66,0') Object.assign(bot.entity, { position: new Vec3(0.5, 63, 0.5), onGround: true }); // the roof is the last
    };
    const r = await buildShelter(bot);
    assert.ok(placed.includes('0,66,0') && r.missing.length === 0, 'the walls and roof are up');
    assert.equal(r.closed, false);
    assert.match(r.line, new RegExp(`^Shelter at 0, 64, 0 is built but you are not standing on its floor \\(at 0\\.50, 63\\.00, 0\\.50 \\(on the ground\\)\\); placed ${placed.length}\\.$`));
});

// #381 review 1: in the shelter the bot is in, a carpet (the bot at y + 0.0625) or a tolerated slab
// (y + 0.5) may be at its feet; a repair there must go ahead (before, it was refused with 0 placed).
test('#381 review 1: a repair with the bot on a carpet (y 64.0625) or on a tolerated slab (y 64.5) closes the shelter', async (t) => {
    t.mock.method(console, 'log', () => {});
    const feet = new Vec3(0, 64, 0);
    const carpet = fakeBot({ cobble: 2, set: shellAt({ '0,64,0': 'carpet', '1,65,0': 'air' }), at: new Vec3(0.5, 64.0625, 0.5) });
    const r1 = await buildShelter(carpet.bot, { site: feet, keepSoft: true });
    assert.equal(r1.closed, true, r1.line);
    assert.deepEqual(carpet.placed, ['1,65,0']);
    const slab = fakeBot({ cobble: 2, set: shellAt({ '0,64,0': 'stone_slab', '-1,64,0': 'air' }), at: new Vec3(0.5, 64.5, 0.5) });
    const r2 = await buildShelter(slab.bot, { site: feet, keepSoft: true, tolerateBody: true });
    assert.equal(r2.closed, true, r2.line);
    assert.deepEqual(slab.placed, ['-1,64,0']);
    // A new site is still judged strictly (its floor's top): the gate2 B tests above.
});

test('#381 review 4: a stop ends the wait for the bot to settle at once', async (t) => {
    t.mock.method(console, 'log', () => {});
    const raised = { '0,64,0': 'cobblestone', '1,64,0': 'cobblestone', '-1,65,0': 'cobblestone', '-1,66,0': 'cobblestone', '0,65,1': 'cobblestone', '0,66,1': 'cobblestone', '0,65,-1': 'cobblestone', '0,66,-1': 'cobblestone' };
    const { bot, placed } = fakeBot({ set: raised, at: new Vec3(0.5, 65.4, 0.5) });
    bot.entity.onGround = false;
    setTimeout(() => { bot.interrupt_code = true; }, 100);
    const start = Date.now();
    const r = await buildShelter(bot);
    assert.ok(Date.now() - start < SETTLE.maxMs - 500, `ended after ${Date.now() - start} ms`);
    assert.equal(r.closed, false);
    assert.equal(r.unsettled, undefined, 'a stop, not a refusal to re-plan');
    assert.match(r.line, /: stopped\.$/);
    assert.deepEqual(placed, []);
});

// CX23 soak (rotn-v0.1.3): an ESM zombie dug the stone shelter and stood in the opening; the repair
// hit it 5 times (with a cobblestone in hand), gave up, "placed nothing" with no word why, and the
// bot died a second later. The hole shelter's roof went the same way 3 s after it closed.
test('CX23 soak: a mob in the opening is hit with the best weapon for as long as it stays (no 5-hit cap), then the cell is closed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    Object.assign(SHELTER_GAP, { swingMs: 5 });
    t.after(() => Object.assign(SHELTER_GAP, saved));
    const axe = { name: 'stone_axe', metadata: 0, count: 1 };
    const { bot, placed } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }), items: [axe] });
    const zombie = { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 20 };
    bot.entities = { 1: bot.entity, 7: zombie };
    const hits = [];
    bot.attack = (e) => { hits.push(bot.heldItem?.name ?? 'hand'); e.health -= 2.5; if (e.health <= 0) delete bot.entities[7]; };
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(hits.length, 8, 'hit until it died, past the old 5');
    assert.ok(hits.every(h => h === 'stone_axe'), `with the axe: ${hits}`);
    assert.equal(r.closed, true, r.line);
    assert.deepEqual(placed, ['1,64,0']);
});

test('CX23 soak: a repair that leaves cells open says why for each cell; a mob that is not hurt is not hit forever', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SHELTER_GAP };
    Object.assign(SHELTER_GAP, { swingMs: 5, maxMs: 2000 });
    t.after(() => Object.assign(SHELTER_GAP, saved));
    // A zombie whose known health does not go down: SHELTER_GAP.noHurtHits hits, then the cell stays open.
    const { bot } = fakeBot({ cobble: 2, set: shellAt({ '1,64,0': 'air', '1,65,0': 'air' }) });
    bot.entities = { 1: bot.entity, 7: { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 20 } };
    let hits = 0;
    bot.attack = () => { hits++; };
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    const n = SHELTER_GAP.noHurtHits;
    assert.equal(hits, 2 * n, 'bounded: noHurtHits hits per cell it stands in (it is 1.95 tall: both cells)');
    assert.equal(r.closed, false);
    assert.equal(r.line, `Shelter at 0, 64, 0 is not closed: 2 open (1, 64, 0: a zombie stands in it (hit ${n} times); 1, 65, 0: a zombie stands in it (hit ${n} times)); placed 0.`);
});

test('CX23 soak: after hitting a mob out of the opening, a hurt bot too hungry to heal (food below 18) eats', async (t) => {
    const logs = [];
    t.mock.method(console, 'log', (...a) => logs.push(a.join(' ')));
    const saved = { ...SHELTER_GAP };
    Object.assign(SHELTER_GAP, { swingMs: 5 });
    t.after(() => Object.assign(SHELTER_GAP, saved));
    const bread = { name: 'bread', metadata: 0, count: 2 };
    const { bot } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }), items: [bread] });
    Object.assign(bot, { health: 12, food: 14 });
    bot.consume = () => { bread.count--; bot.food += 5; return Promise.resolve(); };
    const zombie = { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 5 };
    bot.entities = { 1: bot.entity, 7: zombie };
    bot.attack = (e) => { e.health -= 5; if (e.health <= 0) delete bot.entities[7]; };
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r.closed, true, r.line);
    assert.equal(bread.count, 1, 'one bread eaten');
    assert.match(bot.output, /Ate between fights \(health 12, food 14 -> 19\)\./);
    // Not hurt, or fed enough to heal: no eating.
    const fed = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }), items: [{ name: 'bread', metadata: 0, count: 2 }] });
    Object.assign(fed.bot, { health: 12, food: 18 });
    let eaten = 0;
    fed.bot.consume = () => { eaten++; return Promise.resolve(); };
    fed.bot.entities = { 1: fed.bot.entity, 7: { id: 7, name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95, health: 5 } };
    fed.bot.attack = (e) => { delete fed.bot.entities[7]; };
    await buildShelter(fed.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(eaten, 0);
});


// Soak 3 (rotn-v0.1.5), the lead's (b): with no weapon, back away from an opening a mob holds into an
// enclosed column on the far side, sealing the shelter's own column behind; never out into the open.
function holeShelter({ dirt = 4, cobble = 0, piles = 0, set = {} } = {}) {
    // A hole shelter: the bot at 0 61 0 underground (dirt below 64), the east wall dug open.
    const base = { '0,61,0': 'air', '0,62,0': 'air', '1,61,0': 'air', '1,62,0': 'air', ...set };
    const more = [...(dirt ? [{ name: 'dirt', metadata: 0, count: dirt }] : []), ...(piles ? [{ name: 'betterwithmods:dirt_pile', metadata: 0, count: piles }] : [])];
    const f = fakeBot({ cobble, pickaxe: false, at: new Vec3(0.5, 61, 0.5), set: base, items: more });
    f.bot.entities = { 7: { id: 7, type: 'mob', name: 'zombie', position: new Vec3(1.5, 61, 0.5), height: 1.95 } };
    return f;
}
const OPEN_EAST = [new Vec3(1, 61, 0), new Vec3(1, 62, 0)];

test('#470 review 1: a cell is held only with the mob\'s body in it, or (a wall cell) just reaching in; the reviewer\'s four cases are not held', () => {
    const site = new Vec3(0, 61, 0);
    const at = (x, y, z) => { const { bot } = holeShelter(); bot.entities[7].position = new Vec3(x, y, z); return bot; };
    // In the opening: both wall cells of the column it stands in.
    assert.deepEqual(heldCells(at(1.5, 61, 0.5), site, OPEN_EAST).map(h => key(h.cell)), ['1,61,0', '1,62,0']);
    // About to step in: its body reaches BACK_AWAY.margin past the outer face.
    assert.equal(heldCells(at(2.0 + 0.3 + BACK_AWAY.margin - 0.05, 61, 0.5), site, OPEN_EAST).length, 2);
    // 1. Beyond an empty opening (in the next cell out, its middle): not held.
    assert.deepEqual(heldCells(at(2.5, 61, 0.5), site, OPEN_EAST), []);
    // 2. Diagonal to the opening: not held.
    assert.deepEqual(heldCells(at(1.5, 61, 1.5), site, OPEN_EAST), []);
    // 3. Outside a closed wall with the roof open: the roof gets no margin, and nothing is in it.
    assert.deepEqual(heldCells(at(1.5, 63, 0.5), site, [new Vec3(0, 63, 0)]), []);
    // 4. Outside a closed corner, beside (not across) an open wall cell: not held.
    assert.deepEqual(heldCells(at(1.5, 61, 1.5), site, [new Vec3(0, 61, 1)]), []);
});

test('soak 3 (b): retreatPlan picks the enclosed column across from the opening; never into the open', () => {
    const { bot } = holeShelter();
    const plan = retreatPlan(bot, new Vec3(0, 61, 0), OPEN_EAST);
    assert.deepEqual(plan.dir, new Vec3(-1, 0, 0), 'across from the opening');
    assert.equal(key(plan.to), '-1,61,0');
    assert.deepEqual(plan.dig.map(key), ['-1,62,0', '-1,61,0']);
    assert.deepEqual(plan.seal.map(key), ['0,61,0', '0,62,0']);
    // A gravel block over the west column would fall in: another enclosed side instead.
    const gravel = holeShelter({ set: { '-1,63,0': 'gravel' } });
    assert.ok(['0,61,1', '0,61,-1'].includes(key(retreatPlan(gravel.bot, new Vec3(0, 61, 0), OPEN_EAST).to)));
    // Fewer than two blocks to seal with: none.
    assert.equal(retreatPlan(holeShelter({ dirt: 1 }).bot, new Vec3(0, 61, 0), OPEN_EAST), null);
    // A surface shelter (open air outside the walls): never out into the open.
    const surface = fakeBot({ cobble: 4, set: { ...shellAt({ '1,64,0': 'air', '1,65,0': 'air' }) } });
    assert.equal(retreatPlan(surface.bot, new Vec3(0, 64, 0), [new Vec3(1, 64, 0), new Vec3(1, 65, 0)]), null);
});

test('#470 review 3: a seal that fails leaves the bot in plan.to and says why (each seal step)', async (t) => {
    t.mock.method(console, 'log', () => {});
    for (const lost of ['0,61,0', '0,62,0']) {
        const { bot, placed } = holeShelter();
        const place = bot.placeBlock;
        bot.placeBlock = (ref, face) => (key(ref.position.plus(face)) === lost ? Promise.resolve() : place(ref, face)); // never lands
        const plan = retreatPlan(bot, new Vec3(0, 61, 0), OPEN_EAST);
        const r = await backAway(bot, plan);
        assert.deepEqual(r, { why: `could not seal ${lost.replaceAll(',', ', ')}` });
        assert.ok(bot.entity.position.floored().equals(plan.to), 'in plan.to');
        assert.deepEqual(placed, lost === '0,61,0' ? [] : ['0,61,0']);
    }
});

test('soak 3 (b): backAway digs the column by hand, steps in and seals the shelter\'s column behind with held dirt', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, dug, placed, world } = holeShelter();
    const plan = retreatPlan(bot, new Vec3(0, 61, 0), OPEN_EAST);
    const r = await backAway(bot, plan);
    assert.deepEqual(r, { site: new Vec3(-1, 61, 0) }, bot.output);
    assert.deepEqual(dug, ['-1,62,0', '-1,61,0']);
    assert.deepEqual(placed, ['0,61,0', '0,62,0']);
    assert.equal(world.get('0,61,0').name, 'dirt');
    assert.ok(bot.entity.position.floored().equals(new Vec3(-1, 61, 0)));
    assert.match(bot.output, /Backed away from the opening into -1, 61, 0 and sealed 0, 61, 0 and 0, 62, 0 behind\./);
});

// Soak 3, the lead's (c): wall, roof and seal blocks the nearby diggers cannot break (rotn-data
// mob-digging.json, canMobDig): zombies dig dirt by hand, cobblestone only with a pickaxe in hand.
test('soak 3 (c): wallItems puts the blocks the diggers cannot break first, cobblestone first; none is safe from a zombie holding a pickaxe', () => {
    const dirt = { name: 'dirt', metadata: 0, count: 30 };
    const cobble = { name: 'cobblestone', metadata: 0, count: 2 };
    const meta = { name: 'undergroundbiomes:metamorphic_cobble', metadata: 0, count: 9 };
    const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: {} };
    assert.deepEqual(nearbyDiggers(bot), [{ name: 'minecraft:zombie', held: [], assumed: true }], 'none loaded: an empty-handed zombie is assumed');
    assert.deepEqual(wallItems(bot, [dirt, meta, cobble]).map(i => i.name), ['cobblestone', 'undergroundbiomes:metamorphic_cobble', 'dirt']);
    assert.equal(mobProof(dirt, nearbyDiggers(bot)), false);
    assert.equal(mobProof(cobble, nearbyDiggers(bot)), true);
    // A zombie that picked up the bot's lost pickaxe.
    const armed = { id: 3, type: 'mob', name: 'zombie', position: new Vec3(5, 64, 0), heldItem: { name: 'stone_pickaxe' } };
    bot.entities = { 3: armed };
    assert.deepEqual(heldTools(armed), [{ type: 'pickaxe', level: 0 }], 'a stone pickaxe is level 0 on this pack');
    assert.deepEqual(nearbyDiggers(bot), [{ name: 'minecraft:zombie', held: [{ type: 'pickaxe', level: 0 }] }]);
    assert.equal(mobProof(cobble, nearbyDiggers(bot)), false);
    // A Zombie Player is no digger (mob-digging.json): the assumed zombie stands in for it.
    bot.entities = { 4: { id: 4, type: 'mob', name: 'zombie_players:zombie_player', position: new Vec3(5, 64, 0), heldItem: { name: 'stone_pickaxe' } } };
    assert.deepEqual(nearbyDiggers(bot), [{ name: 'minecraft:zombie', held: [], assumed: true }]);
    // Far off (beyond DIGGERS.range): not counted.
    bot.entities = { 3: { ...armed, position: new Vec3(100, 64, 0) } };
    assert.deepEqual(nearbyDiggers(bot)[0].held, []);
});

test('soak 3 (c): a repair says so when a digger near holds a tool that breaks every block held; the back-away seals with cobblestone before dirt', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot } = fakeBot({ cobble: 4, set: shellAt({ '1,64,0': 'air' }) });
    bot.entities = { 3: { id: 3, type: 'mob', name: 'zombie', position: new Vec3(6.5, 64, 0.5), heldItem: { name: 'stone_pickaxe' } } };
    await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.match(bot.output, /A zombie near holds a pickaxe: none of the blocks you hold stops it \(best: cobblestone\)\./);

    const { bot: hole, world } = holeShelter({ dirt: 4, cobble: 2 });
    const plan = retreatPlan(hole, new Vec3(0, 61, 0), OPEN_EAST);
    assert.deepEqual(await backAway(hole, plan), { site: new Vec3(-1, 61, 0) });
    assert.equal(world.get('0,61,0').name, 'cobblestone');
    assert.equal(world.get('0,62,0').name, 'cobblestone');
});

test('#472 nits 2 and 4: the warning names the mob that beats the best block and how (a tool, "an axe", or by hand); none for the assumed zombie; each tool class once', () => {
    const dirt = { name: 'dirt', metadata: 0, count: 10 };
    const cobble = { name: 'cobblestone', metadata: 0, count: 10 };
    const planks = { name: 'planks', metadata: 0, count: 10 };
    const zombie = { name: 'minecraft:zombie', held: [] };
    assert.equal(blockDefeat([dirt], [{ ...zombie, assumed: true }]), null, 'no real digger near: no warning');
    assert.equal(blockDefeat([dirt], [zombie]), 'A zombie near digs it by hand: none of the blocks you hold stops it (best: dirt).');
    assert.equal(blockDefeat([dirt, cobble], [zombie]), null, 'the cobblestone stops it');
    assert.equal(blockDefeat([cobble], [{ name: 'minecraft:zombie', held: [{ type: 'pickaxe', level: 0 }] }]), 'A zombie near holds a pickaxe: none of the blocks you hold stops it (best: cobblestone).');
    assert.equal(blockDefeat([planks], [{ name: 'minecraft:husk', held: [{ type: 'axe', level: 0 }] }]), 'A husk near digs it by hand: none of the blocks you hold stops it (best: planks).', 'wood needs no tool');
    // A tool-free digger (Requires Tools off): it digs cobblestone by hand.
    assert.equal(blockDefeat([cobble], [{ name: 'minecraft:silverfish', held: [] }]), 'A silverfish near digs it by hand: none of the blocks you hold stops it (best: cobblestone).');
    // heldTools: the held item is also equipment[0]: once.
    const pick = { name: 'stone_pickaxe' };
    assert.deepEqual(heldTools({ heldItem: pick, equipment: [pick, null] }), [{ type: 'pickaxe', level: 0 }]);
});

test('#474 review 2: the seal\'s dirt is crafted from piles before any dig; a craft that fails leaves the bot where it is, nothing dug', async (t) => {
    t.mock.method(console, 'log', () => {});
    // Only piles held: 8 piles, enough for 2 dirt; the craft fails.
    const failed = holeShelter({ dirt: 0, piles: 8 });
    const plan = retreatPlan(failed.bot, new Vec3(0, 61, 0), OPEN_EAST);
    assert.ok(plan, 'the piles count towards the seal');
    const crafts = [];
    const r = await backAway(failed.bot, plan, { craft: (b, name, n) => { crafts.push([name, n]); return Promise.resolve(false); } });
    assert.deepEqual(r, { why: 'only 0 of the 2 blocks to seal with (no more dirt crafted from piles)' });
    assert.deepEqual(crafts, [['dirt:0', 2]], 'tried before anything else');
    assert.deepEqual(failed.dug, [], 'nothing dug');
    assert.ok(failed.bot.entity.position.floored().equals(new Vec3(0, 61, 0)), 'not moved');
    // The craft works: the dirt is made first, then the dig, the step and the seal.
    const ok = holeShelter({ dirt: 0, piles: 8 });
    const order = [];
    const dig = ok.bot.dig;
    ok.bot.dig = (b) => { order.push('dig'); return dig(b); };
    const craft = (b, name, n) => {
        order.push('craft');
        const p = ok.items.find(i => i.name === 'betterwithmods:dirt_pile');
        p.count -= 4 * n;
        ok.items.push({ name: 'dirt', metadata: 0, count: n });
        return Promise.resolve(true);
    };
    const r2 = await backAway(ok.bot, retreatPlan(ok.bot, new Vec3(0, 61, 0), OPEN_EAST), { craft });
    assert.deepEqual(r2, { site: new Vec3(-1, 61, 0) }, ok.bot.output);
    assert.deepEqual(order, ['craft', 'dig', 'dig']);
});

// Soak 5 (01:27, death 4): "the repair placed nothing (2 open: not tried; nothing to place a block
// against)": the lower wall was a wall when the repair came to it, and the zombie dug it during the
// repair. The reason now says so.
test('soak 5: a cell that was a wall when the repair came to it and is open at the end: "opened during the repair"', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, world } = fakeBot({ cobble: 2, set: shellAt({ '1,65,0': 'air' }) });
    const place = bot.placeBlock;
    bot.placeBlock = (ref, face) => { world.set('1,64,0', 'air'); return place(ref, face); }; // dug meanwhile
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r.closed, false);
    assert.match(r.line, /1, 64, 0: opened during the repair \(a wall when checked\)/);
    assert.doesNotMatch(r.line, /not tried/);
});

// Soak 5 (00:46): "the block did not stay (placed twice)" with a troll at the roof. The reason now
// names what is in the cell and any body over it (a wide one need not stand in the cell).
test('soak 5: "did not stay" names what is in the cell now and the entities over it', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot } = fakeBot({ cobble: 2, set: shellAt({ '1,64,0': 'air' }) });
    bot.placeBlock = () => Promise.resolve(); // the server never keeps it
    bot.entities = { 1: bot.entity, 9: { id: 9, name: 'iceandfire:if_troll', type: 'mob', position: new Vec3(2.6, 64, 0.5), width: 1.5, height: 3.6 } };
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r.closed, false);
    assert.match(r.line, /1, 64, 0: the block did not stay \(placed twice; now air; iceandfire:if_troll over the cell; against /);
});

// #502 nit 2: "over the cell" names bodies only, never an XP orb, an arrow or an item.
test('#502 nit 2: overlapping skips XP orbs, arrows and items', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { overlapping } = await import('./shelter.js');
    const { bot } = fakeBot({ cobble: 2, set: shellAt({ '1,64,0': 'air' }) });
    const over = (type, name) => ({ id: name, name, type, position: new Vec3(1.5, 64, 0.5), width: 0.5, height: 0.5 });
    bot.entities = { 1: bot.entity, a: over('orb', 'experience_orb'), b: over('object', 'arrow'), c: over('object', 'item'), d: over('mob', 'zombie') };
    assert.deepEqual(overlapping(bot, new Vec3(1, 64, 0)).map(e => e.name), ['zombie']);
    bot.entities = { 1: bot.entity, a: over('orb', 'experience_orb'), b: over('object', 'arrow') };
    bot.placeBlock = () => Promise.resolve(); // never kept
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.match(r.line, /1, 64, 0: the block did not stay \(placed twice; now air; against /);
});

// Soak 5 Fix B (PR 5), the lead's rule: an avoid mob that digs through anything (the troll: rotn-data
// #496, a blast that breaks every block below explosion resistance 8.37 from 1.73 to 5.47 blocks) is
// burrowed away from, never fought: a 1x2 column beside the bot (or two blocks down) that takes it
// farther, in ground enclosed on every other side, sealed behind; a pickaxe it holds may dig stone.
const troll = (x, y, z) => ({ id: 9, type: 'mob', name: 'iceandfire:if_troll', position: new Vec3(x, y, z), height: 3.5, width: 1.2 });
const withTroll = (f, t) => { f.bot.entities = { ...(f.bot.entities ?? {}), 9: t }; return f; };
/** Digging the block under the bot drops it onto the next solid block (as the server would). */
const withGravity = (f) => {
    const dig = f.bot.dig;
    f.bot.dig = async (b) => {
        await dig(b);
        const feet = f.bot.entity.position.floored();
        let y = feet.y;
        while (y > 0 && f.bot.blockAt(new Vec3(feet.x, y - 1, feet.z)).boundingBox === 'empty') y--;
        if (y !== feet.y) f.bot.entity.position = new Vec3(f.bot.entity.position.x, y, f.bot.entity.position.z);
    };
    return f;
};

test('PR 5: burrowsFrom: the troll (a blaster, avoid); never a zombie (needs tools for rock) or a creeper; its ranges and burrowThreat', () => {
    assert.equal(burrowsFrom(troll(0, 0, 0)), true);
    assert.equal(burrowsFrom({ name: 'zombie', type: 'mob' }), false);
    assert.equal(burrowsFrom({ name: 'creeper', type: 'mob' }), false);
    const r = burrowRanges(troll(0, 0, 0));
    assert.deepEqual([BURROW.startMargin, BURROW.stopMargin, BURROW.maxSteps, BURROW.maxMs], [1.5, 2.5, 16, 60_000]);
    assert.ok(Math.abs(r.start - 6.97) < 1e-9 && Math.abs(r.stop - 7.97) < 1e-9, JSON.stringify(r));
    const near = withTroll(holeShelter(), troll(6.5, 61, 0.5));
    assert.equal(burrowThreat(near.bot).mob.id, 9, '6 blocks: within ~7');
    assert.equal(burrowThreat(withTroll(holeShelter(), troll(7.6, 61, 0.5)).bot), null, '7.1 blocks: not yet');
    assert.equal(burrowThreat(holeShelter().bot), null, 'a zombie in the opening: no burrow');
});

test('PR 5: burrowStep picks the enclosed side column farthest from the troll; stone only with a pickaxe; never into water, under gravel, or into the open', () => {
    const t = troll(4.5, 61, 0.5); // east, 4 blocks
    const step = burrowStep(withTroll(holeShelter(), t).bot, t);
    assert.deepEqual([step.kind, key(step.to), step.dig.map(key), step.seal.map(key)], ['side', '-1,61,0', ['-1,62,0', '-1,61,0'], ['0,61,0', '0,62,0']]);
    assert.ok(Math.abs(step.d - 5) < 1e-9, 'its new cell\'s middle 5 blocks from the troll (4 now)');
    // Stone to the west: not by hand; a held pickaxe digs it.
    const stone = { '-1,61,0': 'stone', '-1,62,0': 'stone' };
    const bare = burrowStep(withTroll(holeShelter({ set: stone }), t).bot, t);
    assert.equal(bare.to, undefined);
    assert.match(bare.why, /-1,0: stone at -1, 62, 0 cannot be dug/);
    const pick = withTroll(holeShelter({ set: stone }), t);
    pick.items.push({ name: 'stone_pickaxe', metadata: 0, count: 1 });
    assert.equal(key(burrowStep(pick.bot, t).to), '-1,61,0', 'with a pickaxe');
    // Water beyond the column, gravel over it, a cave beside it: no.
    for (const [set, why] of [[{ '-2,61,0': 'water' }, /-1,0: water at -2, 61, 0: not enclosed/], [{ '-1,63,0': 'gravel' }, /-1,0: gravel above would fall in/], [{ '-1,61,1': 'air' }, /-1,0: air at -1, 61, 1: not enclosed/]]) {
        const r = burrowStep(withTroll(holeShelter({ set }), t).bot, t);
        assert.equal(r.to, undefined, JSON.stringify(set));
        assert.match(r.why, why);
    }
    // Nothing to seal with: no step (soak 10, N1: on a stone floor; a dirt floor seals a step down itself).
    assert.deepEqual(burrowStep(withTroll(holeShelter({ dirt: 0, set: { '0,60,0': 'stone' } }), t).bot, t), { why: 'no blocks to seal with' });
    // #507 review 1: gravel as the floor of the west column (it falls when the bot stands on it over
    // a cave): no; the next best side is not farther, so no step at all.
    const gravelFloor = burrowStep(withTroll(holeShelter({ set: { '-1,60,0': 'gravel' } }), t).bot, t);
    assert.equal(gravelFloor.to, undefined);
    assert.match(gravelFloor.why, /-1,0: no firm floor at -1, 60, 0 \(gravel\)/);
    assert.match(burrowStep(withTroll(holeShelter({ set: { '-1,60,0': 'sand' } }), t).bot, t).why, /-1,0: no firm floor at -1, 60, 0 \(sand\)/);
    // Gravel beyond the column with air under it would fall into the tunnel: no; on dirt it stays: yes.
    const loose = burrowStep(withTroll(holeShelter({ set: { '-2,61,0': 'gravel', '-2,60,0': 'air' } }), t).bot, t);
    assert.match(loose.why, /-1,0: gravel at -2, 61, 0 has nothing solid under it and would fall in/);
    assert.equal(key(burrowStep(withTroll(holeShelter({ set: { '-2,61,0': 'gravel' } }), t).bot, t).to), '-1,61,0', 'gravel on dirt beside it: fine');
});

test('PR 5 (the surface-shelter escape): in a surface shelter the first step is two blocks down, sealed above', async (t) => {
    t.mock.method(console, 'log', () => {});
    const tr = troll(3.5, 64, 0.5);
    const f = withGravity(withTroll(fakeBot({ cobble: 4, set: shellAt() }), tr));
    const step = burrowStep(f.bot, tr);
    assert.deepEqual([step.kind, key(step.to), step.dig.map(key), step.seal.map(key)], ['down', '0,62,0', ['0,63,0', '0,62,0'], ['0,64,0']]);
    const r = await takeBurrowStep(f.bot, step);
    assert.deepEqual(r, { site: new Vec3(0, 62, 0) }, f.bot.output);
    assert.deepEqual(f.dug, ['0,63,0', '0,62,0']);
    assert.deepEqual(f.placed, ['0,64,0'], 'sealed above');
    assert.ok(f.bot.entity.position.floored().equals(new Vec3(0, 62, 0)));
});

test('PR 5: burrowAway tunnels until the troll is ~8 blocks off, sealing behind each step; bounded by the night\'s steps; never a hit', async (t) => {
    t.mock.method(console, 'log', () => {});
    const tr = troll(3.5, 61, 0.5); // 3 blocks east of the hole shelter at 0 61 0
    const f = withTroll(holeShelter({ dirt: 12 }), tr);
    let hits = 0;
    f.bot.attack = () => { hits++; };
    const r = await burrowAway(f.bot, tr);
    // The stop is measured from where the bot stands (it steps in to within 0.15 of a cell's middle,
    // from the east): 7.9 at -5 61 0, so one more step.
    assert.deepEqual([r.stopped, r.steps, key(r.site)], ['far', 6, '-6,61,0'], f.bot.output);
    assert.ok(tr.position.distanceTo(f.bot.entity.position) >= burrowRanges(tr).stop);
    assert.deepEqual(f.placed, ['0,61,0', '0,62,0', '-1,61,0', '-1,62,0', '-2,61,0', '-2,62,0', '-3,61,0', '-3,62,0', '-4,61,0', '-4,62,0', '-5,61,0', '-5,62,0'], 'each cell left is sealed');
    assert.equal(hits, 0);
    assert.match(f.bot.output, /Burrowed aside into -1, 61, 0, 4\.0 blocks from the iceandfire:if_troll, and sealed 0, 61, 0 and 0, 62, 0 behind\./);
    // The night's budget.
    const b = withTroll(holeShelter({ dirt: 12 }), troll(3.5, 61, 0.5));
    assert.deepEqual(await burrowAway(b.bot, b.bot.entities[9], { maxSteps: 2 }).then(x => [x.stopped, x.steps]), ['budget', 2]);
    // Gone: it stops at once.
    const g = holeShelter({ dirt: 12 });
    assert.deepEqual(await burrowAway(g.bot, troll(3.5, 61, 0.5)).then(x => [x.stopped, x.steps]), ['gone', 0]);
    // Cornered: the reason, no step.
    // (soak 10, N1: a dirt floor seals a step down itself, so the floor here is stone.)
    const c = withTroll(holeShelter({ dirt: 0, set: { '0,60,0': 'stone' } }), troll(3.5, 61, 0.5));
    assert.deepEqual(await burrowAway(c.bot, c.bot.entities[9]), { steps: 0, site: null, stopped: 'cornered', why: 'no blocks to seal with' });
});

// Soak 7 (rotn-v0.1.13, death 1, C): a zombie walked into the bot's cell through the opened wall;
// the morning burrows away from a mob in reach (a step down first), never sealing a cell a body holds.
test('soak 7 (C): burrowStep with prefer down takes the step down when it is allowed; no step seals a cell a body is in', () => {
    const zombieAt = (x) => { const f = holeShelter(); const z = f.bot.entities[7]; z.position = new Vec3(x, 61, 0.5); z.width = 0.6; return { bot: f.bot, z }; };
    // A zombie 2 blocks east: the west column (3.0 from it) is farther than two down (2.8).
    const far = zombieAt(2.5);
    assert.deepEqual([burrowStep(far.bot, far.z).kind, key(burrowStep(far.bot, far.z).to)], ['side', '-1,61,0'], 'the farthest wins without prefer');
    const down = burrowStep(far.bot, far.z, { prefer: 'down' });
    assert.deepEqual([down.kind, key(down.to), down.seal.map(key)], ['down', '0,59,0', ['0,61,0']]);
    // A zombie 0.3 m from the bot, in its cell: every step would seal that cell.
    const inCell = zombieAt(0.8);
    const none = burrowStep(inCell.bot, inCell.z, { prefer: 'down' });
    assert.equal(none.to, undefined);
    assert.match(none.why, /down: a body in 0, 61, 0, which the step seals/);
    assert.match(none.why, /-1,0: a body in 0, 61, 0, which the step seals/);
    // Beside the cell (its box ends at the wall plane): the step down is allowed.
    const beside = zombieAt(1.3);
    assert.equal(burrowStep(beside.bot, beside.z, { prefer: 'down' }).kind, 'down');
});

test('soak 7 (C): burrowAway stops at stopAt (the mob\'s reach + margin) instead of the troll range', async (t) => {
    t.mock.method(console, 'log', () => {});
    const f = withGravity(holeShelter({ dirt: 12 }));
    const zombie = Object.assign(f.bot.entities[7], { position: new Vec3(1.3, 61, 0.5), width: 0.6 });
    const r = await burrowAway(f.bot, zombie, { maxSteps: 3, stopAt: 1.93, prefer: 'down' });
    assert.deepEqual([r.steps, r.stopped], [1, 'far'], f.bot.output);
    assert.ok(f.bot.entity.position.floored().equals(new Vec3(0, 59, 0)), 'two down, out of its reach');
    assert.deepEqual(f.placed, ['0,61,0'], 'sealed above');
});

test('soak 7 (c): a mob hit out of the opening is hit with the best weapon in hand, and the weapon is logged', async (t) => {
    const logs = [];
    t.mock.method(console, 'log', (...a) => logs.push(a.join(' ')));
    const saved = { ...SHELTER_GAP };
    Object.assign(SHELTER_GAP, { swingMs: 10 });
    t.after(() => Object.assign(SHELTER_GAP, saved));
    const { bot } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }), items: [{ name: 'pyrotech:crude_axe', metadata: 0, count: 1 }, { name: 'stone_axe', metadata: 0, count: 1 }, { name: 'stone_sword', metadata: 0, count: 1 }] });
    const zombie = { name: 'zombie', type: 'mob', position: new Vec3(1.5, 64, 0.5), height: 1.95 };
    bot.entities = { 1: bot.entity, 7: zombie };
    const held = [];
    bot.attack = () => { held.push(bot.heldItem?.name ?? 'hand'); zombie.position = new Vec3(3.5, 64, 0.5); };
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r.closed, true, bot.output);
    assert.deepEqual(held, ['stone_sword']);
    assert.ok(logs.includes('[survival] weapon stone_sword (cell)'), logs.join('\n'));
});

// Soak 10 (rotn-v0.1.16, 15:51, N1): a zombie dug into the dirt shelter; the bot had no block left and
// no weapon, hit back by hand and died. With no block held, a step down on dirt or grass seals itself
// with the dirt it digs (4 piles by hand make 1 dirt).
test('soak 10 (N1): with no block held, a step down on dirt seals itself with the dirt it digs; on stone, or a step aside, it needs a block', async (t) => {
    t.mock.method(console, 'log', () => {});
    const f = withGravity(holeShelter({ dirt: 0 }));
    const zombie = Object.assign(f.bot.entities[7], { position: new Vec3(1.3, 61, 0.5), width: 0.6 });
    const dig = f.bot.dig;
    f.bot.dig = async (b) => { const was = f.bot.blockAt(b.position).name; await dig(b); if (was === 'dirt') f.items.push(n(PILE, 4)); };
    const step = burrowStep(f.bot, zombie, { prefer: 'down' });
    assert.deepEqual([step.kind, step.selfSeal, key(step.to), step.seal.map(key)], ['down', true, '0,59,0', ['0,61,0']]);
    assert.equal(burrowStep(f.bot, zombie).kind, 'down', 'without prefer too: no step aside can seal');
    const { craft, calls } = fakeCraft(f.items);
    const r = await takeBurrowStep(f.bot, step, { craft });
    assert.deepEqual(r, { site: new Vec3(0, 59, 0) }, f.bot.output);
    assert.deepEqual(f.dug, ['0,60,0', '0,59,0']);
    assert.deepEqual(f.placed, ['0,61,0'], 'sealed above with the dug dirt');
    assert.ok(calls.some(([name]) => /^dirt/.test(name)), JSON.stringify(calls));
    // A stone floor (no pickaxe): no step at all.
    const s = holeShelter({ dirt: 0, set: { '0,60,0': 'stone' } });
    assert.deepEqual(burrowStep(s.bot, s.bot.entities[7], { prefer: 'down' }), { why: 'no blocks to seal with' });
    // The dug dirt gave nothing (the piles never came): in the hole, not sealed, and said.
    const lost = withGravity(holeShelter({ dirt: 0 }));
    Object.assign(lost.bot.entities[7], { position: new Vec3(1.3, 61, 0.5), width: 0.6 });
    const r2 = await takeBurrowStep(lost.bot, burrowStep(lost.bot, lost.bot.entities[7], { prefer: 'down' }), { craft: fakeCraft(lost.items).craft });
    assert.equal(r2.why, 'the dug dirt gave 0 of the 1 blocks to seal with');
    assert.deepEqual(lost.placed, []);
});

// Soak 10 (S2, the lead after rotn-data): logs and planks break by hand on RotN (about 3 s) and drop
// themselves; stone-type blocks never break by hand. With no dirt left, a repair without a pickaxe
// uses logs or planks; never cobblestone.
const dirtShell = (changes = {}) => {
    const set = {};
    for (const [x, z] of SIDES) { set[`${x},64,${z}`] = 'dirt'; set[`${x},65,${z}`] = 'dirt'; }
    set['0,66,0'] = 'dirt';
    return { ...set, ...changes };
};
test('soak 10 (S2): a repair with no dirt left places a log (it breaks by hand); dirt first while any is left; never cobblestone without a pickaxe', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { isWoodWall, isWall } = await import('./night.js');
    assert.equal(isWoodWall({ name: 'log', metadata: 1 }), true);
    assert.equal(isWoodWall({ name: 'planks', metadata: 0 }), true);
    assert.equal(isWoodWall({ name: 'cobblestone', metadata: 0 }), false);
    assert.equal(isWall({ name: 'log', metadata: 1 }), true, 'a log in a wall is a wall');
    const LOG = { name: 'log', metadata: 1 };
    // One cell open, no dirt, 3 spruce logs: the log goes in.
    const one = fakeBot({ cobble: 0, pickaxe: false, set: dirtShell({ '1,64,0': 'air' }), items: [n(LOG, 3)] });
    const r = await buildShelter(one.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r.closed, true, one.bot.output);
    assert.deepEqual(one.placed, ['1,64,0']);
    assert.equal(one.world.get('1,64,0').name, 'log');
    assert.match(one.bot.output, /No dirt left for all of the repair: 0 dirt, then logs or planks \(they break by hand in the morning\)\./);
    // Two open, 1 dirt and logs: the dirt first, then a log.
    const two = fakeBot({ cobble: 0, pickaxe: false, set: dirtShell({ '1,64,0': 'air', '1,65,0': 'air' }), items: [n(DIRT, 1), n(LOG, 3)] });
    const r2 = await buildShelter(two.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r2.closed, true, two.bot.output);
    assert.deepEqual(two.placed.map(c => two.world.get(c).name), ['dirt', 'log']);
    // No pickaxe, cobblestone and no dirt or logs: nothing placed (never stone-type).
    const rock = fakeBot({ cobble: 5, pickaxe: false, set: dirtShell({ '1,64,0': 'air' }) });
    const r3 = await buildShelter(rock.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r3.closed, false);
    assert.deepEqual(rock.placed, []);
    // Not a repair (a new night shelter) with only logs: still dirt only.
    const fresh = fakeBot({ cobble: 0, pickaxe: false, items: [n(LOG, 20)] });
    const r4 = await buildShelter(fresh.bot);
    assert.equal(r4.closed, false);
    assert.deepEqual(fresh.placed, []);
});

// #580 review 1 and 5: the usual open-ground floor is grass (not in the dirt ore), and the soak 10
// shelter was a single cell on open ground: with no block held, the step down on grass seals itself.
test('#580 review 1 and 5: the soak 10 single cell on open ground, grass floor, a zombie in the opening, no block held: a step down sealed with the dug dirt', async (t) => {
    t.mock.method(console, 'log', () => {});
    const set = dirtShell({ '1,64,0': 'air', '0,63,0': 'grass' });
    const f = withGravity(fakeBot({ cobble: 0, pickaxe: false, set }));
    const z = { id: 7, type: 'mob', name: 'zombie', position: new Vec3(1.5, 64, 0.5), height: 1.95, width: 0.6 };
    f.bot.entities = { 7: z };
    const dig = f.bot.dig;
    f.bot.dig = async (b) => { const was = f.bot.blockAt(b.position).name; await dig(b); if (was === 'dirt' || was === 'grass') f.items.push(n(PILE, 4)); };
    const step = burrowStep(f.bot, z, { prefer: 'down' });
    assert.deepEqual([step.kind, step.selfSeal, key(step.to), step.dig.map(key), step.seal.map(key)], ['down', true, '0,62,0', ['0,63,0', '0,62,0'], ['0,64,0']], JSON.stringify(step));
    const r = await takeBurrowStep(f.bot, step, { craft: fakeCraft(f.items).craft });
    assert.deepEqual(r, { site: new Vec3(0, 62, 0) }, f.bot.output);
    assert.deepEqual(f.placed, ['0,64,0'], 'sealed above, under the zombie\'s reach');
    // A grass floor in a hole shelter too (#580 review 1: isSoftWall missed grass).
    const g = holeShelter({ dirt: 0, set: { '0,60,0': 'grass' } });
    Object.assign(g.bot.entities[7], { position: new Vec3(1.3, 61, 0.5), width: 0.6 });
    assert.equal(burrowStep(g.bot, g.bot.entities[7], { prefer: 'down' }).selfSeal, true);
});

// #580 review 2: a modded log placed sideways has axis bits (+4, +8) its ore entry does not list.
test('#580 review 2: a sideways modded log is a wood wall (so a repair keeps it); a crafting table is a wall but never a repair item', async () => {
    const { isWoodWall, isWoodItem } = await import('./night.js');
    for (const meta of [0, 4, 8, 12]) assert.equal(isWoodWall({ name: 'biomesoplenty:log_0', metadata: meta }), true, `log_0:${meta}`);
    assert.equal(isWoodWall({ name: 'betterwithmods:blood_log', metadata: 5 }), true);
    assert.equal(isWoodItem({ name: 'biomesoplenty:log_0', metadata: 0 }), true);
    assert.equal(isWoodItem({ name: 'crafting_table', metadata: 0 }), false, 'never placed in a repair');
    assert.equal(isWoodWall({ name: 'dirt', metadata: 0 }), false);
});

// Soak 11 night 1 (rotn-v0.1.17), B: from 21:05:58 every shelter at -95, 66, -134 failed the same way,
// "1 open (-95, 68, -134: the block did not stay (placed twice; now air)); placed 0", 3 tries, a hole
// and 4 quiet retries, always the same site.
test('soak 11 (B4): a replaceable block (a snow layer) never holds a placement: the roof is held by a prop, never placed against the snow', async (t) => {
    t.mock.method(console, 'log', () => {});
    // A hole at 0 61 0, closed on every side, its roof cell 0 63 0 open with air beside it and a snow layer on top.
    const set = { '1,61,0': 'dirt', '1,62,0': 'dirt', '0,63,0': 'air', '1,63,0': 'air', '-1,63,0': 'air', '0,63,1': 'air', '0,63,-1': 'air', '0,64,0': 'snow_layer' };
    const f = holeShelter({ dirt: 4, set });
    delete f.bot.entities[7];
    const refs = [];
    const place = f.bot.placeBlock;
    f.bot.placeBlock = (ref, face) => { refs.push(ref.name); return place(ref, face); };
    const r = await buildShelter(f.bot, { site: new Vec3(0, 61, 0), keepSoft: true });
    assert.ok(!refs.includes('snow_layer'), `never against the snow: ${refs.join(' ')}`);
    assert.equal(r.closed, true, r.line);
    assert.ok(f.placed.includes('0,63,0') && f.placed.length === 2, `a prop, then the roof: ${f.placed.join(' ')}`);
});

test('soak 11 (B2, B1): never placed into the bot\'s own box (waited out, then said, and the cell is stuck); the reason names the face and where the bot was', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SETTLE };
    Object.assign(SETTLE, { maxMs: 200 });
    t.after(() => Object.assign(SETTLE, saved));
    // The hole closed on every side, its roof cell 0 63 0 open; the bot afloat at 61.6: its box (to 63.4) reaches it.
    const f = holeShelter({ dirt: 4, set: { '1,61,0': 'dirt', '1,62,0': 'dirt', '0,63,0': 'air' } });
    delete f.bot.entities[7];
    f.bot.entity.position = new Vec3(0.5, 61.6, 0.5);
    const r = await buildShelter(f.bot, { site: new Vec3(0, 61, 0), keepSoft: true, tolerateBody: true });
    assert.equal(r.closed, false);
    assert.match(r.line, /0, 63, 0: the bot's own body is in it \(at 0\.50, 61\.60, 0\.50/);
    assert.ok((r.stuck ?? []).some(c => key(c) === '0,63,0'), JSON.stringify(r.stuck));
    assert.deepEqual(f.placed, [], 'nothing placed into it');
    // B1: a block that does not stay names the face and the bot.
    const g = fakeBot({ cobble: 2, set: shellAt({ '1,64,0': 'air' }) });
    g.bot.placeBlock = () => Promise.resolve(); // the server never keeps it
    const r2 = await buildShelter(g.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.match(r2.line, /1, 64, 0: the block did not stay \(placed twice; now air; against [a-z_:]+ at -?\d+, -?\d+, -?\d+ \(face -?\d, -?\d, -?\d\); the bot at 0\.50, 64\.00, 0\.50/);
    assert.ok(r2.stuck.some(c => key(c) === '1,64,0'));
});

test('soak 11 (Q3): a shelter with water in the bot\'s cells is given up (flooded, both cells stuck), not sealed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const f = holeShelter({ dirt: 4, set: { '0,61,0': 'water' } });
    delete f.bot.entities[7];
    const r = await buildShelter(f.bot, { site: new Vec3(0, 61, 0), keepSoft: true, floodCheck: true });
    assert.deepEqual([r.closed, r.flooded, r.stuck.map(key)], [false, true, ['0,61,0', '0,62,0']]);
    assert.match(r.line, /^Giving up the shelter at 0, 61, 0: water came into it \(water at 0, 61, 0\)\.$/);
    assert.deepEqual(f.placed, []);
    // #586 review 2: a repair of the shelter the bot is in (no floodCheck) still repairs with water at its feet.
    const rep = holeShelter({ dirt: 4, set: { '0,61,0': 'water' } });
    delete rep.bot.entities[7];
    const r2 = await buildShelter(rep.bot, { site: new Vec3(0, 61, 0), keepSoft: true, tolerateBody: true });
    assert.equal(r2.flooded, undefined, r2.line);
    assert.ok(rep.placed.length > 0 && r2.closed, `repaired: ${rep.placed.join(' ')} | ${r2.line}`);
});

test('soak 11 (B3): chooseSite skips a site that needs a cell to avoid; buildShelter takes another', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot } = fakeBot();
    const first = chooseSite(bot, 4);
    assert.ok(first);
    const avoid = new Set([key(first.feet.offset(0, 2, 0))]); // its roof cell failed before
    const other = chooseSite(bot, 4, { avoid });
    assert.ok(other && !other.feet.equals(first.feet), 'another site');
    const tally = new Map();
    chooseSite(bot, 4, { avoid, tally });
    assert.ok(tally.get('a cell failed here before') >= 1);
    const r = await buildShelter(bot, { avoid });
    assert.ok(r.feet && !r.feet.equals(first.feet), r.line);
});

test('soak 11 (C1): out of blocks part-way with dirt piles left: more dirt is crafted and the build goes on', async (t) => {
    t.mock.method(console, 'log', () => {});
    // A dirt shelter with three open walls; 1 dirt held and 12 piles (3 dirt).
    const { bot, items } = fakeBot({ cobble: 0, pickaxe: false, set: dirtShell({ '1,64,0': 'air', '-1,64,0': 'air', '0,64,1': 'air' }), items: [n(DIRT, 1), n(PILE, 12)] });
    const { craft, calls } = fakeCraft(items);
    // The first placement uses a dirt that never lands (20:51: one short at the end), so the dirt
    // crafted up front (exactly the 3 cells) runs out at the last cell, with 4 piles left.
    const place = bot.placeBlock;
    let lost = false;
    bot.placeBlock = (ref, face) => {
        if (!lost) { lost = true; bot.heldItem.count--; return Promise.resolve(); }
        return place(ref, face);
    };
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true, craft });
    assert.equal(r.closed, true, r.line);
    assert.equal(calls.filter(([name]) => /^dirt/.test(name)).length, 2, `up front, then once more part-way: ${JSON.stringify(calls)}`);
    assert.match(bot.output, /The shelter needs 1 more blocks: making 1 dirt/);
});

// Soak 11 nights 1 to 3 (B5): the failing roofs were placed from the dirt stack Corpse Complex kept
// through a death; the closing ones from dirt crafted just before. A place that leaves the cell air
// and the stack unchanged is followed by a window click that resyncs the slot, and one more try.
test('soak 11 (B5): the block did not stay and the held stack did not shrink: the slot is resynced, and the next try lands', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, items, placed } = fakeBot({ cobble: 0, pickaxe: false, set: dirtShell({ '1,64,0': 'air' }), items: [{ ...DIRT, count: 2, slot: 36 }] });
    bot.inventory.slots = new Array(46).fill(null);
    bot.inventory.slots[36] = items[0];
    const moves = [];
    let synced = false;
    bot.moveSlotItem = (from, to) => { moves.push([from, to]); synced = true; items[0].slot = to; return Promise.resolve(); };
    const place = bot.placeBlock;
    bot.placeBlock = (ref, face) => (synced ? place(ref, face) : Promise.resolve()); // out of step until resynced
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.equal(r.closed, true, r.line);
    assert.deepEqual(moves, [[36, 9]]);
    assert.deepEqual(placed, ['1,64,0']);
    // Never placed (resynced or not): the reason names the held stack, before and after.
    const g = fakeBot({ cobble: 0, pickaxe: false, set: dirtShell({ '1,64,0': 'air' }), items: [{ ...DIRT, count: 2, slot: 36 }] });
    g.bot.inventory.slots = new Array(46).fill(null);
    g.bot.moveSlotItem = () => Promise.resolve();
    g.bot.placeBlock = () => Promise.resolve();
    const r2 = await buildShelter(g.bot, { site: new Vec3(0, 64, 0), keepSoft: true });
    assert.match(r2.line, /held dirt in slot 36: 2 before, 2 after \(the slot was resynced between the tries\)/);
});

// Soak 11 (A1): the caller's abort stops a repair between cells (and between a cell's placements).
test('soak 11 (A1): buildShelter with an abort stops before the next cell and says why', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot({ cobble: 10, set: shellAt({ '1,64,0': 'air', '1,65,0': 'air', '-1,64,0': 'air' }) });
    let calls = 0;
    const abort = () => (++calls > 1 ? 'hit by a zombie' : null);
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true, abort });
    assert.equal(r.aborted, 'hit by a zombie');
    assert.equal(r.closed, false);
    assert.ok(placed.length <= 1, `stopped early: ${placed.join(' ')}`);
    // No abort: the same repair closes.
    const ok = fakeBot({ cobble: 10, set: shellAt({ '1,64,0': 'air', '1,65,0': 'air', '-1,64,0': 'air' }) });
    const r2 = await buildShelter(ok.bot, { site: new Vec3(0, 64, 0), keepSoft: true, abort: () => null });
    assert.equal(r2.closed, true, ok.bot.output);
    assert.equal(r2.aborted, undefined);
});

// Soak 11 (A4): 21:04 the zombie dug the hole's shaft from above: standing over the open cell, it held it.
test('soak 11 (A4): a mob standing on or just over an open cell, in its column, holds it; one beside the column does not', () => {
    const site = new Vec3(0, 61, 0);
    const at = (x, y, z) => { const { bot } = holeShelter(); bot.entities[7].position = new Vec3(x, y, z); return bot; };
    const shaft = [new Vec3(0, 63, 0)]; // the roof cell of the hole, open
    assert.deepEqual(heldCells(at(0.5, 64, 0.5), site, shaft).map(h => key(h.cell)), ['0,63,0'], 'standing on it');
    assert.deepEqual(heldCells(at(0.5, 65.2, 0.5), site, shaft).map(h => key(h.cell)), ['0,63,0'], 'just over it (falling, or on a block above)');
    assert.deepEqual(heldCells(at(0.5, 66, 0.5), site, shaft), [], 'two blocks up: not yet');
    assert.deepEqual(heldCells(at(1.5, 64, 0.5), site, shaft), [], 'beside the column');
});

// Soak 11 death 4 (21:57:06, G): the zombie dug the pocket's roof and dropped into the bot's own cell;
// the repair "closed the shelter at -117, 64, -29" with it inside, and the bot died sealed in with it.
test('soak 11 (G1): a shelter with a hostile body in the bot\'s two cells is never counted closed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
    bot.entities = { 1: bot.entity, 7: { name: 'zombie', type: 'mob', position: new Vec3(0.8, 64, 0.2), height: 1.95 } };
    const r = await buildShelter(bot);
    assert.deepEqual(placed, ['1,64,0'], 'the wall is still placed');
    assert.equal(r.closed, false, r.line);
    assert.equal(r.inside?.name, 'zombie');
    assert.match(r.line, /^Shelter at 0, 64, 0 is not closed: zombie is inside it, at 0, 64, 0; placed 1\.$/);
    // A passive animal in the cell does not stop it closing (shelterEnemy).
    const p = fakeBot({ cobble: 1, set: shellAt({ '1,64,0': 'air' }) });
    p.bot.entities = { 1: p.bot.entity, 8: { name: 'chicken', type: 'mob', position: new Vec3(0.8, 64, 0.2), height: 0.7 } };
    assert.equal((await buildShelter(p.bot)).closed, true);
});

// #584 nit 8: a stop fillCell saw between its tries ended that cell only; the loop went on (its own check
// clear again) and could close the shelter while the result still said "aborted".
test('#584 nit 8: a stop seen inside a cell ends the build there; no later cell is placed', async (t) => {
    t.mock.method(console, 'log', () => {});
    const { bot, placed } = fakeBot({ cobble: 10, set: shellAt({ '1,64,0': 'air', '1,65,0': 'air', '-1,64,0': 'air' }) });
    let calls = 0;
    const abort = () => (++calls === 2 ? 'hit by a zombie' : null); // only fillCell's check sees it
    const r = await buildShelter(bot, { site: new Vec3(0, 64, 0), keepSoft: true, abort });
    assert.equal(r.aborted, 'hit by a zombie');
    assert.deepEqual(placed, [], `no later cell: ${placed.join(' ')}`);
});

// #586 re-review nit 1: a stop during the wait for the bot's own box marked the cell stuck, and the night
// routine kept it in badCells: a stop could rule a site out for the night.
test('#586 re-review nit 1: a stop while the bot\'s own box is in the cell is not a stuck cell', async (t) => {
    t.mock.method(console, 'log', () => {});
    const saved = { ...SETTLE };
    Object.assign(SETTLE, { maxMs: 500 });
    t.after(() => Object.assign(SETTLE, saved));
    const f = holeShelter({ dirt: 4, set: { '1,61,0': 'dirt', '1,62,0': 'dirt', '0,63,0': 'air' } });
    delete f.bot.entities[7];
    f.bot.entity.position = new Vec3(0.5, 61.6, 0.5); // its box reaches the roof cell
    // The roof is the only open cell: abort is asked at the loop's top, then in fillCell just before the
    // wait for the bot's box; the stop comes 100 ms into that wait.
    let asks = 0;
    const abort = () => { if (++asks === 2) setTimeout(() => { f.bot.interrupt_code = true; }, 100); return null; };
    const r = await buildShelter(f.bot, { site: new Vec3(0, 61, 0), keepSoft: true, tolerateBody: true, abort });
    assert.equal(r.closed, false);
    assert.equal(r.stuck, undefined, JSON.stringify(r.stuck));
    assert.doesNotMatch(r.line, /the bot's own body is in it/);
});

// Soak 20 (S20a, the lead's answer 3): after the 01:47:34 death every block "did not stay (placed twice; now air)", the
// 24 dirt Corpse Complex kept in slot 37 unchanged: the server's main hand was slot 36 (a 1.12 server holds hotbar slot
// 0 after a death and says nothing; net-forge's patches/mineflayer sends the slot on the respawn). The fake server places
// only from the hotbar slot it holds.
function serverSlotBot(open, { refuse = () => false } = {}) {
    const f = fakeBot({ cobble: 0, pickaxe: false, set: dirtShell(open), items: [{ ...DIRT, count: 24, slot: 37 }] });
    const { bot, items } = f;
    bot.inventory.slots = new Array(46).fill(null);
    bot.inventory.slots[37] = items[0];
    const server = { slot: 0 }, written = [];
    bot._client = { write: (name, data) => { written.push([name, data]); if (name === 'held_item_slot') server.slot = data.slotId; } };
    bot.quickBarSlot = 1;
    bot.setQuickBarSlot = (s) => { if (bot.quickBarSlot === s) return; bot.quickBarSlot = s; bot._client.write('held_item_slot', { slotId: s }); };
    bot.moveSlotItem = (from, to) => {
        const it = bot.inventory.slots[from];
        bot.inventory.slots[from] = null;
        bot.inventory.slots[to] = it;
        if (it) it.slot = to;
        return Promise.resolve();
    };
    const equip = bot.equip;
    // equipToHand (inventory_sync.js): a number-key swap into the hotbar slot the bot holds, with no packet.
    bot.equip = (item, dest) => {
        const hand = 36 + (bot.quickBarSlot ?? 0);
        if (item.slot !== hand) bot.moveSlotItem(item.slot, hand);
        return equip(item, dest);
    };
    const place = bot.placeBlock;
    bot.placeBlock = (ref, face) => {
        const target = ref.position.plus(face);
        if (refuse(target) || bot.inventory.slots[36 + server.slot] !== bot.heldItem) { f.tries.push(key(target)); return Promise.resolve(); }
        return place(ref, face);
    };
    return { ...f, server, written };
}

test('soak 20 (S20a): placed twice, the stack unchanged after a resync, nothing placed yet: the build ends at that cell, no cell is remembered as one that does not stay, one [shelter] line', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (l) => lines.push(l));
    const s = serverSlotBot({ '1,64,0': 'air', '-1,64,0': 'air', '0,64,1': 'air' }); // the server holds slot 0, the bot 1
    const r = await buildShelter(s.bot, { keepSoft: true }); // a new build (no site: not a repair, #706 review 1)
    assert.equal(r.closed, false);
    assert.equal(r.serverRefused, 'the server placed nothing from the dirt in slot 37 (the count unchanged on both tries, the slot resynced between them)');
    assert.equal(r.stuck, undefined, 'not a site problem');
    assert.equal(new Set(s.tries).size, 1, `only the first cell was tried: ${s.tries.join(' ')}`);
    assert.equal(s.tries.length, 2, 'its two tries, nothing more');
    assert.deepEqual(s.written, [], 'nothing sent: the held slot is net-forge\'s (the respawn)');
    assert.equal(lines.filter(l => /^\[shelter\] the server placed nothing from the dirt in slot 37 .*: not placing more from it in this build$/.test(l)).length, 1, lines.join('\n'));
    assert.match(r.line, /held dirt in slot 37: 24 before, 24 after \(the slot was resynced between the tries\); the server placed nothing from the dirt/);
    assert.match(r.line, /stopped before it/);
});

test('soak 20 (S20a): the server in step (net-forge\'s respawn re-select: it holds slot 1): the same shelter closes, nothing refused', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '1,64,0': 'air', '-1,64,0': 'air', '0,64,1': 'air' });
    s.server.slot = 1;
    const r = await buildShelter(s.bot, { keepSoft: true });
    assert.equal(r.closed, true, r.line);
    assert.equal(s.placed.length, 3);
    assert.equal(r.serverRefused, undefined);
});

test('soak 20 (S20a): a stack the server placed from in this build is not refused: a later cell that does not stay is the usual case (remembered)', async (t) => {
    t.mock.method(console, 'log', () => {});
    let first = null;
    const s = serverSlotBot({ '1,64,0': 'air', '-1,64,0': 'air' }, { refuse: (q) => { first ??= key(q); return key(q) !== first; } });
    s.server.slot = 1; // in step: the first cell lands
    const r = await buildShelter(s.bot, { keepSoft: true });
    assert.equal(r.closed, false);
    assert.equal(s.placed.length, 1);
    assert.equal(r.serverRefused, undefined);
    assert.equal(r.stuck?.length, 1, r.line);
    assert.deepEqual(s.written, []);
});

// #706 review 1 (the lead): the stop rule for new builds only (a repair's one refused cell would end it at every check
// all night); a fresh hole too, but its roof stays stuck so #652's one-deeper try still runs.
test('#706 review 1: a repair (a site, no roofRetry) with the signature is not stopped: the cell is remembered as before, no serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '1,64,0': 'air', '-1,64,0': 'air' });
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true }); // the night's repair: a site, no roofRetry
    assert.equal(r.serverRefused, undefined, 'a repair');
    assert.equal(r.stuck?.length, 2, `both cells tried and remembered: ${r.line}`);
    assert.equal(new Set(s.tries).size, 2);
});

test('#706 review 1: a fresh hole whose roof the server places nothing for: serverRefused, and the roof stays stuck (#652\'s deeper try)', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '0,66,0': 'air', '1,66,0': 'dirt', '-1,66,0': 'dirt', '0,66,1': 'dirt', '0,66,-1': 'dirt' }, { refuse: () => true }); // a hole: ground around the roof
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.match(r.serverRefused ?? '', /^the server placed nothing from the dirt in slot 37/);
    assert.deepEqual((r.stuck ?? []).map(key), ['0,66,0'], `${s.tries.join(' ')} | ${r.line}`);
});

// #706 review 5: the signature's parts, each pinned.
test('#706 review 5 (i): try 2 used the stack (its count dropped) although the block did not stay: no serverRefused (the usual case)', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '1,64,0': 'air' }, { refuse: () => true });
    let calls = 0;
    const refused = s.bot.placeBlock;
    s.bot.placeBlock = (ref, face) => { if (++calls === 2) s.items[0].count--; return refused(ref, face); }; // try 2: used, gone
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.equal(r.serverRefused, undefined, `${calls} ${s.items[0].count} ${s.tries.join(' ')} | ${r.line}`);
});

test('#706 review 5 (ii): the resync failed (no free slot): no serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '1,64,0': 'air', '-1,64,0': 'air' }, { refuse: () => true });
    s.bot.moveSlotItem = () => Promise.reject(new Error('rejected'));
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.equal(r.serverRefused, undefined, r.line);
    assert.doesNotMatch(r.line, /resynced between the tries/);
});

test('#706 review 5 (iii): a body over the cell (a chicken\'s box from the next cell): no serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '1,64,0': 'air' }, { refuse: () => true });
    s.bot.entities = { 1: s.bot.entity, 9: { name: 'chicken', type: 'mob', position: new Vec3(2.25, 64, 0.5), width: 0.6, height: 0.7 } };
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.equal(r.serverRefused, undefined, r.line);
});

test('#706 review 3 (round 2 nit 1, deterministic): try 2 never reached placeBlock (its supports dug away after try 1): no serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '1,64,0': 'air' }, { refuse: () => true });
    let first = true;
    const refused = s.bot.placeBlock;
    s.bot.placeBlock = (ref, face) => {
        if (first) { first = false; s.world.set('1,63,0', 'air'); s.world.set('1,65,0', 'air'); } // nothing left to place against
        return refused(ref, face);
    };
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.equal(s.tries.filter(k => k === '1,64,0').length, 1, `try 2 sent nothing: ${s.tries.join(' ')}`);
    assert.equal(r.serverRefused, undefined, r.line);
    assert.match(r.line, /1, 64, 0: nothing to place a block against/);
});

// #706 round 2 nit 2: the hole roof's face retries come after both tries; one that used the stack is no "unchanged".
test('#706 round 2 nit 2: a hole roof whose face retry used the stack (the block did not stay): no serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    const s = serverSlotBot({ '0,66,0': 'air', '1,66,0': 'dirt', '-1,66,0': 'dirt', '0,66,1': 'dirt', '0,66,-1': 'dirt' }, { refuse: () => true });
    let calls = 0;
    const refused = s.bot.placeBlock;
    s.bot.placeBlock = (ref, face) => { if (++calls === 3) s.items[0].count--; return refused(ref, face); }; // the first face retry
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.ok(calls >= 3, `the face retries ran: ${calls}`);
    assert.equal(r.serverRefused, undefined, r.line);
    assert.deepEqual((r.stuck ?? []).map(key), ['0,66,0'], 'the usual stuck roof');
});

test('#706 review 4: the cell is not empty after the tries (sand fell into it): no serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    let calls = 0;
    const s = serverSlotBot({ '1,64,0': 'air' }, { refuse: (q) => { if (++calls === 2) setTimeout(() => s.world.set(key(q), 'sand'), 100); return true; } });
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    assert.equal(r.serverRefused, undefined, r.line);
});

test('#706 review 6: earlier stuck cells are kept with serverRefused', async (t) => {
    t.mock.method(console, 'log', () => {});
    // The first cell fails another way (a body over it: stuck, no serverRefused), the next one with the signature.
    const s = serverSlotBot({ '1,64,0': 'air', '-1,64,0': 'air' }, { refuse: () => true });
    s.bot.entities = { 1: s.bot.entity, 9: { name: 'chicken', type: 'mob', position: new Vec3(2.25, 64, 0.5), width: 0.6, height: 0.7 } };
    const r = await buildShelter(s.bot, { site: new Vec3(0, 64, 0), keepSoft: true, roofRetry: true });
    if (r.serverRefused) assert.ok((r.stuck ?? []).some(c => key(c) === '1,64,0'), `the earlier cell kept: ${r.line}`);
    else assert.fail(`expected the second cell to stop the build: ${r.line}`);
});
