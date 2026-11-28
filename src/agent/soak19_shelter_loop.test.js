// #693 review 3 (the lead's decision): soak 19 A with a zombie that hits. At 15:48-15:53 the zombie at -83, 65, 91 stood
// on the bot's diagonal, behind the corner: in the shelter fight's reach, out of Better Combat's sight. A 1.12 zombie's
// melee reach (about 1.43) covers that diagonal (1.41), so it can hit with no sight. Each hit ends a back-off, so one fight
// is tried; the night routine does not fight first a mob backed off from within 2 min, even after a hurt, and that mob's
// hit does not stop the repair (a closed shelter stops the hits). Here the night routine (nightTick) and self_defense run
// together for 3 min on a fake clock (node:test mock timers), with the zombie hitting every second and digging the wall
// open again 10 s after each repair. Fights, repairs and journal lines stay bounded. Fake bot, agent and ops; no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { setImmediate } from 'node:timers';
import { __setRegistryForTest } from '../utils/mcdata.js';
import './agent.js'; // the real import order (commands/index.js first)
import { __modeForTest, __resetThreatLease, shelterQuiet } from './modes.js';
import { nightTick, nightState, resetNight, BLOCKED_REPAIR } from './night_routine.js';
import { SHELTER_FIGHT, noteShelterBlocked } from './library/skills.js';

const reg = minecraftData('1.12.2');
__setRegistryForTest(reg);
const NIGHT = 15000;
const SITE = new Vec3(0, 64, 0);
const AXE = { name: 'stone_axe', metadata: 0, count: 1, type: 275 };
const flush = () => new Promise(resolve => setImmediate(resolve));

function world({ repair = 'closes' } = {}) {
    __resetThreatLease();
    const self = { id: 0, name: 'player', type: 'player', position: new Vec3(0.5, 64, 0.5), height: 1.8 };
    // -83, 65, 91 against the bot's -82, 65, 92: the cell diagonal to the bot's, 1.41 blocks away.
    const zombie = { id: 1, name: 'zombie', type: 'mob', position: new Vec3(-0.5, 64, -0.5), height: 1.8 };
    const chat = [], counts = { attacks: 0 };
    const bot = {
        username: 'FRCFLD', entity: self, entities: { 0: self, 1: zombie }, registry: reg, version: '1.12.2',
        health: 20, food: 20, isAlive: true, lastDamageTime: -1e9, lastDamageTaken: 0, rotnSheltered: false, interrupt_code: false, output: '',
        time: { timeOfDay: NIGHT },
        blockAt: () => null, clearControlStates() {}, setControlState() {},
        inventory: { items: () => [AXE], slots: [] }, heldItem: null,
        equip: () => Promise.resolve(), lookAt: () => Promise.resolve(),
        // Better Combat refuses every hit: the zombie is behind the corner (net-forge #541's 'sight').
        attack: () => { counts.attacks++; return Promise.resolve({ sent: false, path: null, waitedMs: 0, reason: 'sight' }); },
        pvp: { attack() {}, stop() {} },
        pathfinder: { goal: null, setMovements() {}, setGoal() {}, stop() {}, isMoving: () => false, goto: () => Promise.resolve(), getPathFromTo: function* () { yield { result: { status: 'success', path: [] } }; } },
        modes: { behavior_log: '', pause() {}, unpause() {}, anyActive: () => false },
        nearestEntity: (match) => Object.values(bot.entities).filter(e => e !== self && match(e))
            .sort((a, b) => a.position.distanceTo(self.position) - b.position.distanceTo(self.position))[0] ?? null,
    };
    // One action at a time, as Mindcraft's: a new one interrupts the running one (interrupt_code) and runs after it.
    const actions = {
        executing: false, currentActionLabel: '', current: null, labels: [],
        stop() { return Promise.resolve(); },
        async runAction(label, fn) {
            while (this.executing) { bot.interrupt_code = true; await this.current; }
            bot.interrupt_code = false;
            this.executing = true;
            this.currentActionLabel = label;
            this.labels.push(label);
            this.current = (async () => { try { await fn(); } finally { this.executing = false; this.currentActionLabel = ''; } })();
            await this.current;
            return { message: '', interrupted: false };
        },
    };
    const agent = {
        bot, chat, actions, shut_up: true, openChat: (l) => chat.push(l), isIdle: () => !actions.executing,
        self_prompter: { active: true, loop_active: false, isActive() { return this.active; }, stop() { this.active = false; }, isPaused: () => false },
        control: { blocking: () => null },
    };
    const opening = [SITE.offset(1, 0, 0), SITE.offset(1, 1, 0)];
    const o = { open: [], repairs: 0, closedAt: null };
    Object.assign(o, {
        siteNeeds: () => ({ todo: o.open }),
        // The night's build: closed at once. A repair takes 2 s, looking at its abort every 100 ms (as fillCell between cells).
        // repair 'none' (#693 round 2 review 2): no block to place, so the shelter stays open and the mode runs.
        buildShelter: async (b, opts = {}) => {
            if (!opts.site) return { closed: true, feet: SITE, placed: 10, line: 'Shelter closed' };
            o.repairs++;
            if (repair === 'none') return { closed: false, feet: SITE, placed: 0, line: `Shelter at 0, 64, 0 is not closed: 2 open (no block left to place); placed 0.` };
            for (let ms = 0; ms < 2000; ms += 100) {
                const why = opts.abort?.() ?? null;
                if (why) return { closed: false, feet: SITE, placed: 0, aborted: why, line: `stopped: ${why}` };
                if (bot.interrupt_code) return { closed: false, feet: SITE, placed: 0, line: 'stopped' };
                await new Promise(r => setTimeout(r, 100));
            }
            o.open = [];
            o.closedAt = Date.now();
            return { closed: true, feet: SITE, placed: 2, line: 'Shelter closed' };
        },
        digOut: () => Promise.resolve(SITE.offset(1, 0, 0)),
        hasWeapon: () => true, heldCells: () => [], meleeNear: () => [zombie], mobInReach: () => zombie, repairBlocks: () => 4,
        retreatPlan: () => null, backAway: () => Promise.resolve({ why: 'no' }), dangerInReach: () => null, hostileNear: () => true,
    });
    return { agent, bot, zombie, chat, counts, o, opening };
}

/**
 * Runs agent.update's order every 300 ms for `ms` on the fake clock: the modes first (bot.modes.update: self_defense here),
 * then autonomyTick -> nightTick (agent.js:623-627). The zombie hits every second (health to `hit`, back to `heal` 300 ms
 * later) and, with `reopen`, digs the wall open again 10 s after each repair closed it.
 */
async function run(t, { ms = 180_000, hit = 19, heal = 20, healAfter = 300, reopen = true, repair = 'closes', setup = () => {} } = {}) {
    const logs = [], times = [];
    t.mock.method(console, 'log', (...a) => { logs.push(a.join(' ')); times.push(Date.now()); });
    t.mock.method(console, 'warn', (...a) => { logs.push(a.join(' ')); times.push(Date.now()); });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
    const w = world({ repair });
    const { agent, bot, o, opening } = w;
    resetNight(agent);
    t.after(() => resetNight(agent));
    setup(w);
    const mode = __modeForTest('self_defense');
    // In the shelter first (built, closed), as at 15:48:36.
    nightTick(agent, { now: Date.now(), ops: o });
    for (let k = 0; k < 6; k++) await flush();
    assert.equal(nightState(agent).state, 'inside');
    assert.equal(bot.rotnSheltered, true);
    bot.health = heal;
    const start = Date.now();
    const step = 50; // 300 ms (the update loop) is a multiple
    let reopenAt = start + 1000;
    for (let k = 0; k <= ms; k += step) {
        const now = Date.now();
        if ((now - start) % 1000 === 0) { bot.health = hit; bot.lastDamageTime = now; bot.lastDamageTaken = heal - hit; } // a hit every second
        if ((now - start) % 1000 === healAfter) bot.health = heal; // healed meanwhile
        if (reopen && o.closedAt && now - o.closedAt >= 10_000) { o.closedAt = null; reopenAt = now; } // dug open again 10 s after each close
        if (reopenAt !== null && now >= reopenAt && o.open.length === 0) { o.open = opening; reopenAt = null; }
        if ((now - start) % 300 === 0) {
            if (!shelterQuiet('self_defense', bot) && mode.on && !mode.active) await mode.update(agent);
            nightTick(agent, { now, ops: o });
        }
        t.mock.timers.tick(step);
        for (let j = 0; j < 6; j++) await flush();
    }
    const at = (re) => logs.map((l, i) => [l, times[i] - start]).filter(([l]) => re.test(l));
    return { ...w, logs, at, start };
}

test('#693 review 3: a diagonal zombie out of sight hitting every 1 s for 3 min: bounded fights (not one every 4.5 s), the repair tried and closing, bounded journal lines', async (t) => {
    const { chat, o, logs, at, agent } = await run(t);
    assert.equal(nightState(agent).state, 'inside');
    const fights = at(/^\[survival\] fight start zombie \(shelter\)/).length;
    const backoffs = at(/^\[shelter\] zombie#1 /);
    // A fight every 4.5 s (the soak 19 loop) would be about 40; the first, then one after recentMs (2 min) ran out.
    assert.ok(fights >= 1 && fights <= 3, `${fights} fights:\n${backoffs.join('\n')}`);
    assert.equal(backoffs.length, fights, 'one [shelter] line per back-off');
    assert.ok(o.repairs >= 6, `${o.repairs} repairs tried`); // a breach every ~12 s, seen at the inside check (CHECK_MS)
    assert.equal(at(/^\[night\] the repair closed the shelter/).length, o.repairs, 'each closed it');
    assert.equal(at(/the repair stopped: hit by|not repairing now: hit by/).length, 0, 'the blocked zombie\'s hits never stop the repair');
    assert.ok(chat.length <= 12, `${chat.length} said lines:\n${chat.join('\n')}`);
    assert.ok(logs.length <= 120, `${logs.length} journal lines in 3 min:\n${logs.join('\n')}`);
    assert.equal(SHELTER_FIGHT.recentMs, 120_000);
});

// #693 round 2 review 2: with the repair closing the shelter, the fights above are bounded by the routine (a closed shelter
// is quiet), not by the back-off. Here no block is left to place: the shelter stays open and self_defense runs all along,
// so the fights' times come from the back-off alone: the first, the one a hurt lets through (try 1's), then each back-off
// that runs its whole time (try 2, 60 s: hurt-proof), the one a hurt lets through after it (try 3's), and so on.
test('#693 round 2 review 2: the shelter left open (no block to place) for 3 min: the fights come from the back-off (try 1, the one a hurt lets through, try 2 run whole, try 3 ...), not one every 4.5 s', async (t) => {
    const { at } = await run(t, { repair: 'none' });
    const fights = at(/^\[survival\] fight start zombie \(shelter\)/).map(([, ms]) => Math.round(ms / 1000));
    const backoffs = at(/^\[shelter\] zombie#1 /).map(([l, ms]) => [l.replace(/^.*not fighting it for /, ''), Math.round(ms / 1000)]);
    assert.deepEqual(backoffs.map(([l]) => l), ['30 s (try 1)', '60 s (try 2; a hurt does not end this one)', '120 s (try 3)', '120 s (try 4; a hurt does not end this one)'], `${JSON.stringify(backoffs)}\n${fights}`);
    const [b1, b2, b3, b4] = backoffs.map(([, s]) => s);
    assert.ok(b2 - b1 <= 6, `try 1 ended by a hurt: its one fight at once (${b1} -> ${b2} s)`);
    assert.ok(b3 - b2 >= 60, `try 2 ran its whole 60 s (${b2} -> ${b3} s)`);
    assert.ok(b4 - b3 <= 6, `try 3 ended by a hurt: its one fight (${b3} -> ${b4} s)`);
    // About 40 at one every 4.5 s; here 4 refused, and at most a couple the routine's repair try cut short (no record).
    assert.ok(fights.length >= 4 && fights.length <= 6, `${fights.length} fights at ${fights} s`);
    assert.equal(at(/^\[survival\] fight end zombie stopped after 3 s/).length, 4, 'each refused fight runs its blockedMs (its own reason, review 5)');
});

// #693 round 2 review 3 (the lead's answer): at a health the zombie's next hit may take (its 10.5), the repair's "hit by a
// mob in reach" stop made a repair restart loop under a blocked zombie: 50 repairs started and stopped in 50 s (the burrow
// found no step, and the cornered hand fight skips the blocked mob). The repair now goes on above BLOCKED_REPAIR.minHealth.
const SEAL = [SITE, SITE.offset(0, 1, 0)];
const blockedZombie = (w) => noteShelterBlocked(w.bot, w.zombie, 'sight', Date.now()); // from a fight at a higher health
const noBurrow = (w) => { w.o.burrowAway = () => Promise.resolve({ steps: 0, why: 'no step down (stone below)' }); };

test('#693 round 2 review 3: health 10 (at or below the zombie\'s 10.5), a recently blocked diagonal zombie hitting every 1 s, the shelter open, no way to back away or burrow: the repair finishes within a few seconds, a few repair starts (was 50 in 50 s)', async (t) => {
    assert.deepEqual(BLOCKED_REPAIR, { minHealth: 4 });
    const { at, o, bot } = await run(t, { ms: 60_000, hit: 9.5, heal: 10, healAfter: 100, reopen: false, setup: (w) => { noBurrow(w); blockedZombie(w); } });
    assert.ok(o.repairs >= 1 && o.repairs <= 3, `${o.repairs} repair starts`);
    const closed = at(/^\[night\] the repair closed the shelter/);
    assert.equal(closed.length, 1);
    const opened = at(/: repairing( first)?$/)[0][1];
    assert.ok(closed[0][1] - opened <= 10_000, `closed ${closed[0][1] - opened} ms after the first repair`);
    assert.ok(at(/the repair stopped: hit by/).length <= 1, at(/the repair stopped/).map(([l]) => l).join('\n'));
    assert.equal(bot.rotnSheltered, true);
});

test('#693 round 2 review 3: at health 4 or lower the rule holds (a hit stops the repair): the routine takes its low-health way out (it backs away, once), with a few repair starts', async (t) => {
    const { at, o, agent } = await run(t, { ms: 60_000, hit: 3.5, heal: 4, healAfter: 100, reopen: false, setup: (w) => {
        noBurrow(w);
        blockedZombie(w);
        w.o.retreatPlan = () => ({ to: SITE.offset(-1, 0, 0), dig: [], seal: SEAL });
        w.o.backAway = (b, p) => { w.o.backs = (w.o.backs ?? 0) + 1; w.o.open = []; b.entity.position = p.to.offset(0.5, 0, 0.5); return Promise.resolve({ site: p.to }); };
    } });
    assert.equal(o.backs, 1, at(/^\[night\]/).map(([l, ms]) => `${ms} ${l}`).join('\n'));
    assert.ok(o.repairs <= 3, `${o.repairs} repair starts`);
    assert.ok(nightState(agent).site.equals(SITE.offset(-1, 0, 0)), 'in the column it backed into');
});

