// Soak 19 C (/home/rv/s19-plan-skills.md C, the lead's answer 5, net-forge's /home/rv/s19-netforge.md section 2): after a
// by-hand break the collect waits for the drop and its pickup, ending on the held count rising. 64 "[collect] no X yet"
// lines in soak 19 (56: "no pickup wait; items near: none; the cell is now air"); j:690-719: a 1-rock collect got 0, and
// the drop was counted later. Offline: fake bots, the shared fake world, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers';
import { Vec3 } from 'vec3';
import { fakeWorld } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import './agent.js'; // the real import order (commands/index.js first)
import { awaitDrop, DROP_WAIT } from './library/drop_wait.js';
import * as skills from './library/skills.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const CELL = new Vec3(1, 64, 0);
const BLOCK = { name: 'pyrotech_compat:rock_igneous', position: CELL };

/** A fake bot (events, entities) and the server's side of a drop, on the fake clock: spawn at `spawnMs`, its collect at
 * `collectMs` (entity_destroy with it), the count at `countMs` (the set_slot; null: swallowed by a click, #664). */
function drop(t, { spawnMs = 300, collectMs = 850, countMs = 900, at = CELL, goneMs = null, otherMs = null } = {}) {
    t.mock.timers.reset(); // a test may stage more than one drop
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5_000_000 });
    const bot = new EventEmitter();
    bot.entity = { id: 0, name: 'player', position: new Vec3(0.5, 64, 0.5) };
    bot.entities = { 0: bot.entity };
    const clicks = [];
    for (const name of ['clickWindow', 'equip', 'moveSlotItem', 'toss', 'tossStack', 'unequip']) bot[name] = (...a) => { clicks.push(name); return Promise.resolve(a); };
    let count = 0;
    const item = { id: 77, name: 'item', position: new Vec3(at.x + 0.4, at.y, at.z + 0.6) };
    if (spawnMs !== null) setTimeout(() => { bot.entities[77] = item; bot.emit('entitySpawn', item); }, spawnMs);
    if (collectMs !== null) setTimeout(() => { bot.emit('playerCollect', bot.entity, item); delete bot.entities[77]; }, collectMs);
    if (countMs !== null) setTimeout(() => { count = 1; }, countMs);
    if (goneMs !== null) setTimeout(() => { delete bot.entities[77]; }, goneMs); // despawned, or another player took it
    let other = 0; // #697 review 1: a drop that is not the target (grass: plant fiber)
    if (otherMs !== null) setTimeout(() => { other = 1; }, otherMs);
    const pickups = [];
    return { bot, clicks, pickups, gained: () => count > 0, gave: () => (other ? [['pyrotech:material:12', other]] : []), pickup: () => { pickups.push(Date.now()); return Promise.resolve(true); } };
}

/** awaitDrop on the fake clock: ticks of 10 ms until it settles. */
async function run(t, opts, spawnMs = DROP_WAIT.spawnMs, extra = {}) {
    const d = drop(t, opts);
    let r = null;
    const t0 = Date.now();
    awaitDrop(d.bot, BLOCK, { gained: d.gained, gave: d.gave, target: 'pyrotech:rock', pickup: d.pickup, spawnMs, ...extra }).then(x => { r = x; });
    for (let k = 0; k < 400 && !r; k++) { t.mock.timers.tick(10); await flush(); await flush(); }
    return { ...d, r, took: Date.now() - t0 };
}

test('soak 19 C: DROP_WAIT is the lead\'s answer 5 (1000 ms for the drop, 1000 ms for its pickup), and 300 ms for the drop of a block whose rule can give nothing', () => {
    assert.deepEqual([DROP_WAIT.spawnMs, DROP_WAIT.pickupMs, DROP_WAIT.lowSpawnMs], [1000, 1000, 300]);
});

test('soak 19 C: a late drop (net-forge: the server picks it up about 500-550 ms after the STOP): seen, then counted; it ends on the count rising, not the entity going', async (t) => {
    const { r, pickups, clicks } = await run(t, {});
    assert.equal(r.outcome, 'picked');
    assert.match(r.line, /^\[collect\] the drop of pyrotech_compat:rock_igneous at 1, 64, 0: seen after 3\d\d ms, picked up after 9\d\d ms$/, r.line);
    assert.equal(pickups.length, 1, 'one walk to it');
    assert.deepEqual(clicks, [], 'no window click inside the wait');
});

test('soak 19 C: the server\'s collect seen but the count not risen (its set_slot swallowed by a click, #664): named so, not "none"', async (t) => {
    const { r } = await run(t, { countMs: null });
    assert.equal(r.outcome, 'server');
    assert.match(r.line, /: seen after 3\d\d ms, picked up by the server \(its collect after 8\d\d ms\), inventory not updated yet$/, r.line);
});

test('soak 19 C: a collect with no spawn seen (the item came before the wait, out of 1.5 blocks): the collect still counts; the count rising ends it', async (t) => {
    const { r } = await run(t, { spawnMs: null, collectMs: 400, countMs: 450 });
    assert.equal(r.outcome, 'picked');
    assert.match(r.line, /: no drop seen, picked up after 4\d\d ms$/, r.line);
});

test('soak 19 C: no drop: "none after 1000 ms"; a drop that stays: "not picked up (still on the ground)"', async (t) => {
    const none = await run(t, { spawnMs: null, collectMs: null, countMs: null });
    assert.equal(none.r.outcome, 'none');
    assert.match(none.r.line, /: none after 10\d\d ms$/, none.r.line);
    assert.equal(none.pickups.length, 1, 'the walk to the items near still runs, as before');
});

test('soak 19 C: a drop that stays on the ground is said so; one gone with no collect of the bot is said so', async (t) => {
    const left = await run(t, { collectMs: null, countMs: null });
    assert.equal(left.r.outcome, 'left');
    assert.match(left.r.line, /: seen after 3\d\d ms, not picked up \(still on the ground after \d+ ms\)$/, left.r.line);
});

test('soak 19 C: counted at once: no wait and no line (the pickup walk once, as before)', async (t) => {
    const d = drop(t, { spawnMs: null, collectMs: null, countMs: null });
    const r = await awaitDrop(d.bot, BLOCK, { gained: () => true, pickup: d.pickup });
    assert.deepEqual([r.outcome, r.line, d.pickups.length], ['counted', null, 1]);
});

// ---- #697 review round 1 ----
test('#697 review 1: a drop that is not the target (grass: plant fiber, about twice as often as tinder) ends the wait when it comes in: "not pyrotech:rock (it gave …)", not "inventory not updated yet"', async (t) => {
    const { r, took } = await run(t, { collectMs: 550, countMs: null, otherMs: 600 });
    assert.equal(r.outcome, 'other', r.line);
    assert.match(r.line, /: seen after 3\d\d ms, picked up after 6\d\d ms, not pyrotech:rock \(it gave 1 pyrotech:material:12\)$/, r.line);
    assert.ok(took < 700, `${took} ms (was the whole 1000 ms pickup wait)`);
    // With nothing risen after the collect, "server" as before.
    const s2 = await run(t, { collectMs: 550, countMs: null });
    assert.equal(s2.r.outcome, 'server');
});

test('#697 review 2: the listeners are removed however the wait ends (picked, none, stopped, other); a stop ends it at once, said in the journal', async (t) => {
    let bot = null;
    for (const opts of [{}, { spawnMs: null, collectMs: null, countMs: null }, { countMs: null, otherMs: 400 }]) {
        const d = await run(t, opts);
        bot = d.bot;
        assert.deepEqual([bot.listenerCount('entitySpawn'), bot.listenerCount('playerCollect')], [0, 0], JSON.stringify(opts));
    }
    // stopped() at 100 ms: 'stopped' well before the spawn wait's 1000 ms, a line for it, and no listener left.
    const d = drop(t, { spawnMs: null, collectMs: null, countMs: null });
    let r = null;
    awaitDrop(d.bot, BLOCK, { gained: d.gained, pickup: d.pickup, stopped: () => Date.now() - 5_000_000 >= 100 }).then(x => { r = x; });
    for (let k = 0; k < 400 && !r; k++) { t.mock.timers.tick(10); await flush(); await flush(); }
    assert.equal(r.outcome, 'stopped');
    assert.match(r.line, /^\[collect\] the drop of pyrotech_compat:rock_igneous at 1, 64, 0: wait stopped after 1\d\d ms$/, r.line);
    assert.deepEqual([d.bot.listenerCount('entitySpawn'), d.bot.listenerCount('playerCollect')], [0, 0]);
});

test('#697 review 3: a drop seen, then gone with no collect of the bot and nothing risen: "gone with no pickup by the bot"', async (t) => {
    const { r } = await run(t, { collectMs: null, countMs: null, goneMs: 500 });
    assert.equal(r.outcome, 'gone');
    assert.match(r.line, /: seen after 3\d\d ms, gone with no pickup by the bot$/, r.line);
});

test('#697 review 6: an item that was there before the dig is not this drop (was "seen after 0 ms")', async (t) => {
    const d = drop(t, { spawnMs: null, collectMs: null, countMs: null });
    d.bot.entities[55] = { id: 55, name: 'item', position: new Vec3(1.5, 64, 0.5) }; // an older drop, in the cell
    let r = null;
    awaitDrop(d.bot, BLOCK, { gained: d.gained, pickup: d.pickup, before: new Set([55]) }).then(x => { r = x; });
    for (let k = 0; k < 400 && !r; k++) { t.mock.timers.tick(10); await flush(); await flush(); }
    assert.equal(r.outcome, 'none', r.line);
});

// ---- Through the collect (skills.collectBlock), the fake world ----
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };

test('soak 19 C replay j:690-719: !collectBlocks("pyrotech:rock", 1) on a pile whose drop comes 300 ms after the dig and is picked up by the server at 550 ms: Collected 1 (was 0), no "no … yet"', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    t.mock.method(console, 'warn', () => {});
    // Slot 5 (armour, never in items()) only puts the rock item in the fake registry; the world gives nothing at the dig.
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '1,64,0': 'pyrotech_compat:rock_igneous' }, slots: { 5: ['pyrotech_compat:rock_igneous', 1] }, pathfinder: 'teleport', timeOfDay: 1000, onDig: () => [] });
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null;
    const dig = w.bot.dig;
    w.bot.dig = async (b) => {
        await dig(b);
        const item = w.addEntity({ name: 'item', type: 'object', position: new Vec3(1.4, 64, 0.6) });
        delete w.bot.entities[item.id]; // not there yet
        setTimeout(() => { w.bot.entities[item.id] = item; w.bot.emit('entitySpawn', item); }, 300);
        setTimeout(() => { w.bot.emit('playerCollect', w.bot.entity, item); delete w.bot.entities[item.id]; w.give('pyrotech_compat:rock_igneous', 1, 0); }, 550);
    };
    await skills.collectBlock(w.bot, 'pyrotech:rock', 1);
    assert.match(w.bot.output, /Collected 1 pyrotech:rock/, w.bot.output);
    assert.doesNotMatch(w.bot.output, /no pyrotech:rock yet/);
    assert.ok(lines.some(l => /^\[collect\] the drop of pyrotech_compat:rock_igneous at 1, 64, 0: seen after \d+ ms, picked up after \d+ ms$/.test(l)), lines.join('\n'));
    assert.ok(!lines.some(l => l.startsWith('[collect] no pyrotech:rock yet')), 'the old diagnostic only when no drop came');
});

test('soak 19 C (the lead): with the short spawn wait (300 ms) no drop is "none after 300 ms"; a drop that shows in it still gets the whole pickup wait', async (t) => {
    const none = await run(t, { spawnMs: null, collectMs: null, countMs: null }, DROP_WAIT.lowSpawnMs);
    assert.match(none.r.line, /: none after 3\d\d ms$/, none.r.line);
    const late = await run(t, { spawnMs: 100, collectMs: 1000, countMs: 1050 }, DROP_WAIT.lowSpawnMs);
    assert.equal(late.r.outcome, 'picked', late.r.line);
    assert.match(late.r.line, /: seen after 1\d\d ms, picked up after 10\d\d ms$/, late.r.line);
});

test('soak 19 C (the lead): through the collect, a dead bush (its rule can give nothing) waits 300 ms for its drop; a rock pile (always a drop) the full 1000 ms', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    t.mock.method(console, 'warn', () => {});
    const waitOf = (re) => lines.filter(l => re.test(l)).map(l => Number(l.match(/none after (\d+) ms$/)?.[1]));
    const bush = fakeWorld({ at: new Vec3(0, 64, 0), set: { '1,64,0': 'deadbush' }, pathfinder: 'teleport', timeOfDay: 1000, onDig: () => [] });
    useRegistry(t, bush.bot);
    await skills.collectBlock(bush.bot, 'stick', 1, null, 64, { ...skills.COLLECT_LIMITS, freeMisses: 0, freeMissMax: 0 });
    const b = waitOf(/^\[collect\] the drop of deadbush at /);
    assert.ok(b.length >= 1 && b.every(ms => ms >= 300 && ms < 900), `dead bush: ${b} (${lines.join(' | ')})`);
    lines.length = 0;
    const pile = fakeWorld({ at: new Vec3(0, 64, 0), set: { '1,64,0': 'pyrotech_compat:rock_igneous' }, slots: { 5: ['pyrotech_compat:rock_igneous', 1] }, pathfinder: 'teleport', timeOfDay: 1000, onDig: () => [] });
    __setRegistryForTest(pile.bot.registry);
    pile.bot.inventory.slots[5] = null;
    await skills.collectBlock(pile.bot, 'pyrotech:rock', 1);
    const p = waitOf(/^\[collect\] the drop of pyrotech_compat:rock_igneous at /);
    assert.ok(p.length === 1 && p[0] >= 1000, `rock pile: ${p}`);
});

test('#697 review 1 through the collect: tall grass for tinder whose break gives plant fiber late: the journal says what came, not "inventory not updated yet"; the wait ends at the rise', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    t.mock.method(console, 'warn', () => {});
    // #697 round 2 nit 3: a stick held before the dig (heldBeforeDig not empty): the line names only what came in.
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 5: ['pyrotech:tinder', 1], 6: ['pyrotech:material', 1, 12], 9: ['stick', 3] }, pathfinder: 'teleport', timeOfDay: 1000, onDig: () => [] });
    w.world.set(new Vec3(1, 64, 0), 'tallgrass', 1);
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null; w.bot.inventory.slots[6] = null; // the armour slots only put tinder and plant fiber in the fake registry
    const dig = w.bot.dig;
    w.bot.dig = async (b) => {
        await dig(b);
        const item = w.addEntity({ name: 'item', type: 'object', position: new Vec3(1.5, 64, 0.5) });
        delete w.bot.entities[item.id];
        setTimeout(() => { w.bot.entities[item.id] = item; w.bot.emit('entitySpawn', item); }, 100);
        setTimeout(() => { w.bot.emit('playerCollect', w.bot.entity, item); delete w.bot.entities[item.id]; w.give('pyrotech:material', 1, 12); }, 400);
    };
    const t0 = Date.now();
    await skills.collectBlock(w.bot, 'pyrotech:tinder', 1, null, 64, { ...skills.COLLECT_LIMITS, freeMisses: 0, freeMissMax: 0 });
    const line = lines.find(l => l.startsWith('[collect] the drop of tallgrass at 1, 64, 0'));
    assert.match(line, /: seen after \d+ ms, picked up after \d+ ms, not pyrotech:tinder \(it gave 1 pyrotech:material:12\)$/, lines.join('\n'));
    assert.doesNotMatch(line, /stick/, 'the stick was held before the dig');
    assert.ok(!lines.some(l => /inventory not updated yet/.test(l)));
    assert.ok(Number(line.match(/picked up after (\d+) ms/)[1]) < 800, line);
    assert.ok(Date.now() - t0 < 5000);
});

// ---- #697 round 2 nits (in K2) ----
test('#697 round 2 nit 1: a seen drop that merged into an older item (one there before the dig) which the bot then collects, the set_slot swallowed: "server", not "gone"', async (t) => {
    const d = drop(t, { spawnMs: 300, collectMs: null, countMs: null, goneMs: 400 }); // the new drop merges away at 400 ms
    const old = { id: 55, name: 'item', position: new Vec3(1.5, 64, 0.5) };
    d.bot.entities[55] = old;
    setTimeout(() => { d.bot.emit('playerCollect', d.bot.entity, old); delete d.bot.entities[55]; }, 700);
    let r = null;
    awaitDrop(d.bot, BLOCK, { gained: d.gained, gave: d.gave, pickup: d.pickup, before: new Set([55]) }).then(x => { r = x; });
    for (let k = 0; k < 400 && !r; k++) { t.mock.timers.tick(10); await flush(); await flush(); }
    assert.equal(r.outcome, 'server', r.line);
    assert.match(r.line, /: seen after 3\d\d ms, picked up by the server \(its collect after 7\d\d ms\), inventory not updated yet$/, r.line);
});

test('#697 round 2 nit 2: through the collect, an item lying in the cell before the dig is not this drop (the snapshot is passed): no drop came, "none", not "seen after 0 ms"', async (t) => {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    t.mock.method(console, 'warn', () => {});
    const w = fakeWorld({ at: new Vec3(0, 64, 0), set: { '1,64,0': 'pyrotech_compat:rock_igneous' }, slots: { 5: ['pyrotech_compat:rock_igneous', 1] }, pathfinder: 'teleport', timeOfDay: 1000, onDig: () => [] });
    useRegistry(t, w.bot);
    w.bot.inventory.slots[5] = null;
    // An older drop in the cell, on a ledge the pickup walk does not reach (itemOnGround false: in the air).
    w.addEntity({ name: 'item', type: 'object', position: new Vec3(1.5, 64.9, 0.5) });
    await skills.collectBlock(w.bot, 'pyrotech:rock', 1);
    const line = lines.find(l => l.startsWith('[collect] the drop of pyrotech_compat:rock_igneous at 1, 64, 0'));
    assert.match(line ?? '', /: none after \d+ ms$/, lines.join('\n'));
    assert.ok(!lines.some(l => /seen after 0 ms/.test(l)));
});

test('#702 review 5: the bot collects an older item while the drop it saw is still on the ground: "left", not "server"', async (t) => {
    const d = drop(t, { spawnMs: 300, collectMs: null, countMs: null }); // the seen drop stays
    const old = { id: 55, name: 'item', position: new Vec3(1.5, 64, 0.5) };
    d.bot.entities[55] = old;
    setTimeout(() => { d.bot.emit('playerCollect', d.bot.entity, old); delete d.bot.entities[55]; }, 700);
    let r = null;
    awaitDrop(d.bot, BLOCK, { gained: d.gained, gave: d.gave, pickup: d.pickup, before: new Set([55]) }).then(x => { r = x; });
    for (let k = 0; k < 400 && !r; k++) { t.mock.timers.tick(10); await flush(); await flush(); }
    assert.equal(r.outcome, 'left', r.line);
    assert.match(r.line, /: seen after 3\d\d ms, not picked up \(still on the ground after /, r.line);
});
