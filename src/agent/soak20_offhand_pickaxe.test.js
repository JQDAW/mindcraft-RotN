// Soak 20 (S20b, plan 5c): the death at 01:47:34 (j:2711, mid back-away) lost the club, the stone axe and both stone
// pickaxes (j:2733). Corpse Complex keeps the main hand and the off hand only, and the night's digs had taken the
// off-hand pickaxe into the inventory until the job's end. Now it goes back into the off hand right after the digs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fakeWorld, SLOT } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import * as skills from './library/skills.js';
import { takeBurrowStep } from './library/burrow.js';

const quiet = (t, lines = null) => { t.mock.method(console, 'log', (...a) => lines?.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };
const offName = (w) => w.bot.inventory.slots[SLOT.OFF_HAND]?.name ?? null;

test('soak 20 (S20b, 5c): withOffHandPickaxe puts the off-hand pickaxe a dig took back into the off hand, also when the dig throws', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    const r = await skills.withOffHandPickaxe(w.bot, async () => {
        assert.equal(await skills.offHandToolBack(w.bot), true, 'the dig takes it out');
        assert.notEqual(offName(w), 'stone_pickaxe');
        return 'dug';
    });
    assert.equal(r, 'dug');
    assert.equal(offName(w), 'stone_pickaxe', 'back in the off hand');
    assert.ok(lines.some(l => /^\[hands\] the stone_pickaxe back in the off hand after the night dig/.test(l)), lines.join('\n'));
    await assert.rejects(skills.withOffHandPickaxe(w.bot, async () => { await skills.offHandToolBack(w.bot); throw new Error('dig failed'); }), /dig failed/);
    assert.equal(offName(w), 'stone_pickaxe', 'also after a throw');
    // The off hand held no pickaxe (a weapon, or nothing): nothing moves.
    const c = fakeWorld({ at: new Vec3(0, 64, 0), slots: { [SLOT.OFF_HAND]: ['spartanweaponry:club_wood', 1], 10: ['stone_pickaxe', 1] } });
    __setRegistryForTest(c.bot.registry);
    await skills.withOffHandPickaxe(c.bot, () => Promise.resolve(null));
    assert.equal(offName(c), 'spartanweaponry:club_wood');
});

test('soak 20 (S20b, 5c): a burrow step down with the pickaxe in the off hand: the pickaxe is back in the off hand when the step\'s digs end', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), ground: [{ below: 64, block: 'dirt' }], slots: { [SLOT.OFF_HAND]: ['stone_pickaxe', 1], 36: ['dirt', 8] } });
    useRegistry(t, w.bot);
    const step = { kind: 'down', to: new Vec3(0, 62, 0), dig: [new Vec3(0, 63, 0), new Vec3(0, 62, 0)], seal: [new Vec3(0, 64, 0)] };
    const dug = [];
    const dig = w.bot.dig;
    w.bot.dig = async (block, ...rest) => { await skills.offHandToolBack(w.bot); dug.push(`${block.position}`); return dig.call(w.bot, block, ...rest); };
    const r = await takeBurrowStep(w.bot, step);
    assert.equal(dug.length, 2, JSON.stringify(r));
    assert.equal(offName(w), 'stone_pickaxe', `back in the off hand (${JSON.stringify(r)})`);
});
