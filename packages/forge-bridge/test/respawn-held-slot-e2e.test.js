// Soak 20 (test/evidence/g4/g4soak-20-20261128/driver.log, lines 2733-2751): after the death at 01:47:34 every
// block the bot placed "did not stay (placed twice; now air)", the held dirt 24 before and after. A death's respawn
// (Forge 14.23.5.2860 PlayerList.recreatePlayerEntity) gives the player a new inventory whose held slot is 0 and
// sends no held_item_slot; Corpse Complex puts the kept main hand back at its old index (and lifescroll the scroll
// at index 0). mineflayer kept bot.quickBarSlot and never sent it again (setQuickBarSlot and equip send nothing for
// the same slot), so the server placed from its slot 0. patches/mineflayer (inventory.js) now sends the client's
// slot again on every respawn packet, and forge-bridge logs "[forge-bridge] respawn: held slot N sent again ...;
// hotbar ...". Through Mindcraft's real initBot and mineflayer's real equip and placeBlock, against the fake Forge
// server (fake-containers.js respawnAfterDeath, changeDimension). Loopback only.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpFile } from './helpers.js';
import { I, within, startCraftWorld, stopCraftWorld } from './craft-world.js';
import { inventoryDiff } from './fake-containers.js';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3');
let world;
let restoreLog = null;
after(() => { restoreLog?.(); restoreLog = null; return stopCraftWorld(world ?? {}); });

const until = async (cond, ms, what) => {
    for (let waited = 0; !cond() && waited < ms; waited += 20) await sleep(20);
    assert.ok(cond(), what);
};

test('soak 20: after a death respawn the client sends its held slot again, so a place works; with no slot yet, nothing; a dimension change is harmless', { timeout: 120000 }, async (t) => {
    const lines = [];
    world = await startCraftWorld({ captureFile: tmpFile('respawn-held-slot-e2e.jsonl') });
    const realLog = console.log;
    console.log = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('[forge-bridge] respawn: held slot')) lines.push(a[0]); realLog(...a); };
    restoreLog = () => { console.log = realLog; };
    t.after(() => { restoreLog?.(); restoreLog = null; });
    const { bot } = world;
    const c = world.containers();
    const st = c.state;
    const settled = () => until(() => inventoryDiff(bot.inventory, st).length === 0, 3000, 'the bot\'s view matches the server');
    const cobble = () => bot.inventory.items().find(i => i.type === I.cobble);
    const place = (x, z) => within(10000, bot.placeBlock(bot.blockAt(new Vec3(x, 64, z)), new Vec3(0, 1, 0)), 'placeBlock');
    await settled();

    // 1. No slot selected yet (this login sends no held_item_slot): a respawn sends nothing and logs nothing.
    assert.equal(bot.quickBarSlot, null);
    c.respawnAfterDeath({ keep: Object.fromEntries(st.inv.map((s, i) => [i, s]).filter(([, s]) => s)) });
    await settled();
    await sleep(300);
    assert.deepEqual(st.heldLog, [], 'no held_item_slot');
    assert.deepEqual(lines, []);

    // 2. Cobblestone (slot 40, hotbar 4) in hand: the server holds slot 4, and a place works.
    await bot.equip(cobble(), 'hand');
    await until(() => st.held === 4, 3000, 'the server holds slot 4');
    assert.deepEqual(st.heldLog, [{ slot: 4, respawns: 1 }]);
    await place(6, 6);
    assert.equal(bot.blockAt(new Vec3(6, 65, 6)).name, 'cobblestone');
    assert.equal(c.count(I.cobble), 7);

    // 3. The death: Corpse Complex keeps the main hand (cobblestone x7 at slot 40); slot 36 holds an item the server
    // places nothing from (a stick for the spawn scroll lifescroll puts back at index 0). The new player holds slot 0.
    c.respawnAfterDeath({ keep: { 36: { id: I.stick, count: 1 }, 40: { id: I.cobble, count: 7 } } });
    await settled();
    assert.equal(bot.heldItem?.name, 'cobblestone', 'the client holds the kept cobblestone');
    await bot.equip(cobble(), 'hand');
    // #703 review 2: soak 20's symptom itself, before anything else. On develop's mineflayer the server still holds
    // slot 0 here, places nothing from the stick and answers no update, so this place fails with the count at 7.
    const failed = await place(7, 6).then(() => null, (err) => err.message);
    assert.equal(failed, null, `the place after the death failed (soak 20): ${failed}; the server holds slot ${st.held}, `
        + `cobblestone ${c.count(I.cobble)} (7 before)`);
    assert.equal(bot.blockAt(new Vec3(7, 65, 6)).name, 'cobblestone', 'placed from the kept stack');
    assert.equal(c.count(I.cobble), 6);
    assert.equal(st.held, 4, 'the server holds the kept cobblestone');
    assert.deepEqual(st.heldLog, [{ slot: 4, respawns: 1 }, { slot: 4, respawns: 2 }], 'slot 4 sent again after the respawn, once; equip sent nothing (the same slot)');
    await until(() => lines.length === 1, 5000, 'the held-slot line');
    assert.equal(lines[0], '[forge-bridge] respawn: held slot 4 (window slot 40) sent again (the new player holds slot 0 until told); hotbar '
        + '36 stick x1, 37 empty, 38 empty, 39 empty, 40 cobblestone x7 (held), 41 empty, 42 empty, 43 empty, 44 empty');
    assert.deepEqual(st.placed.map(p => p.target), [{ x: 6, y: 65, z: 6 }, { x: 7, y: 65, z: 6 }]);

    // 4. A dimension change (last: it unloads the world): the same player keeps its slot; the client's resend is the
    // same value, and the server's own held_item_slot (syncPlayerInventory) changes nothing.
    c.changeDimension(-1);
    await until(() => lines.length === 2, 5000, 'the held-slot line');
    await settled();
    await sleep(300);
    assert.deepEqual(st.heldLog.slice(2), [{ slot: 4, respawns: 3 }], 'one resend, the same slot');
    assert.equal(st.held, 4);
    assert.equal(bot.quickBarSlot, 4);
    assert.equal(bot.heldItem?.name, 'cobblestone');
    assert.match(lines[1], /^\[forge-bridge\] respawn: held slot 4 \(window slot 40\) sent again .*40 cobblestone x6 \(held\)/);
    assert.deepEqual(st.rejected, []);
});
