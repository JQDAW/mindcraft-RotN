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
import { nightTick, nightState, resetNight } from './night_routine.js';
import { SHELTER_FIGHT } from './library/skills.js';

const reg = minecraftData('1.12.2');
__setRegistryForTest(reg);
const NIGHT = 15000;
const SITE = new Vec3(0, 64, 0);
const AXE = { name: 'stone_axe', metadata: 0, count: 1, type: 275 };
const flush = () => new Promise(resolve => setImmediate(resolve));

function world() {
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
        buildShelter: async (b, opts = {}) => {
            if (!opts.site) return { closed: true, feet: SITE, placed: 10, line: 'Shelter closed' };
            o.repairs++;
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

test('#693 review 3: a diagonal zombie out of sight hitting every 1 s for 3 min: bounded fights (not one every 4.5 s), the repair tried and closing, bounded journal lines', async (t) => {
    const logs = [];
    t.mock.method(console, 'log', (...a) => logs.push(a.join(' ')));
    t.mock.method(console, 'warn', (...a) => logs.push(a.join(' ')));
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
    const { agent, bot, chat, o, opening } = world();
    resetNight(agent);
    t.after(() => resetNight(agent));
    const mode = __modeForTest('self_defense');
    // In the shelter first (built, closed), as at 15:48:36.
    nightTick(agent, { now: Date.now(), ops: o });
    for (let k = 0; k < 6; k++) await flush();
    assert.equal(nightState(agent).state, 'inside');
    assert.equal(bot.rotnSheltered, true);
    const start = Date.now();
    const step = 50; // 300 ms (the update loop) is a multiple
    let reopenAt = start + 1000;
    for (let ms = 0; ms <= 180_000; ms += step) {
        const now = Date.now();
        if ((now - start) % 1000 === 0) { bot.health = 19; bot.lastDamageTime = now; bot.lastDamageTaken = 1; } // a hit every second
        if ((now - start) % 1000 === 300) bot.health = 20; // healed meanwhile (food 20)
        if (o.closedAt && now - o.closedAt >= 10_000) { o.closedAt = null; reopenAt = now; } // dug open again 10 s after each close
        if (reopenAt !== null && now >= reopenAt && o.open.length === 0) { o.open = opening; reopenAt = null; }
        // agent.update every 300 ms: the modes first (bot.modes.update), then autonomyTick -> nightTick (agent.js:623-627).
        if ((now - start) % 300 === 0) {
            if (!shelterQuiet('self_defense', bot) && mode.on && !mode.active) await mode.update(agent);
            nightTick(agent, { now, ops: o });
        }
        t.mock.timers.tick(step);
        for (let k = 0; k < 6; k++) await flush();
    }
    assert.equal(nightState(agent).state, 'inside');
    const fights = logs.filter(l => l.startsWith('[survival] fight start zombie (shelter)')).length;
    const backoffs = logs.filter(l => l.startsWith('[shelter] zombie#1 '));
    // A fight every 4.5 s (the soak 19 loop) would be about 40; the first, then one after recentMs (2 min) ran out.
    assert.ok(fights >= 1 && fights <= 3, `${fights} fights:\n${backoffs.join('\n')}`);
    assert.equal(backoffs.length, fights, 'one [shelter] line per back-off');
    assert.ok(o.repairs >= 6, `${o.repairs} repairs tried`); // a breach every ~12 s, seen at the inside check (CHECK_MS)
    assert.equal(logs.filter(l => l.startsWith('[night] the repair closed the shelter')).length, o.repairs, 'each closed it');
    assert.equal(logs.filter(l => /the repair stopped: hit by|not repairing now: hit by/.test(l)).length, 0, 'the blocked zombie\'s hits never stop the repair');
    assert.ok(chat.length <= 12, `${chat.length} said lines:\n${chat.join('\n')}`);
    assert.ok(logs.length <= 120, `${logs.length} journal lines in 3 min:\n${logs.join('\n')}`);
    assert.equal(SHELTER_FIGHT.recentMs, 120_000);
});
