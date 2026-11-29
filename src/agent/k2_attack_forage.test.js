// Round 17 K2 (/home/rv/k-plan-skills.md 4.2, 4.4; the lead's answers): canRun and structured results for !attack and
// !forage, from soak 17's failures (dl17 = test/evidence/g4/g4soak-17-20261126/driver.log). Offline: the fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fakeWorld } from '../../test/fixtures/fake-world.mjs';
import { __setRegistryForTest } from '../utils/mcdata.js';
import './agent.js'; // the real import order (commands/index.js first)
import { executeCommand } from './commands/index.js';
import { actionsList } from './commands/actions.js';
import { attackCanRun, attackTexts, forageCanRun, FORAGE_AGAIN, checkCanRun } from './commands/preconditions.js';
import { emptyFacts } from './memory_facts.js';
import * as skills from './library/skills.js';

const quiet = (t, lines = null) => { t.mock.method(console, 'log', (...a) => lines?.push(a.join(' '))); t.mock.method(console, 'warn', () => {}); };
const useRegistry = (t, bot) => { __setRegistryForTest(bot.registry); t.after(() => __setRegistryForTest(null)); };
const cmd = (name) => actionsList.find(c => c.name === name);
const agentFor = (bot, runs = []) => ({
    name: 'FRCFLD', blocked_actions: [], history: { facts: emptyFacts() }, bot,
    actions: { runAction: async (label, fn) => { runs.push(label); bot.output = ''; await fn(); return { success: true, message: `Action output:\n${bot.output}`, interrupted: false, timedout: false }; } },
});
const HEN = 'animania:hen_rhode_island_red';

// ---- !attack ----
test('K2 dl17:1393/1414: the hen in sight at 41 blocks, !attack reaches 24: said how far and to go to it first; nothing runs (was "Could not find any … to attack")', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1] }, timeOfDay: 1000 });
    useRegistry(t, w.bot);
    w.addEntity({ name: HEN, type: 'mob', position: new Vec3(41, 64, 0) });
    assert.deepEqual(attackCanRun({ bot: w.bot }, HEN), { code: 'out-of-reach', why: `The nearest ${HEN} is 41 blocks away, and !attack reaches 24. Go to it first: !searchForEntity("${HEN}", 64), then !attack.` });
    const runs = [];
    const agent = agentFor(w.bot, runs);
    const reply = await executeCommand(agent, `!attack("${HEN}")`);
    assert.deepEqual(runs, [], 'perform never ran');
    assert.match(reply, /^The nearest animania:hen_rhode_island_red is 41 blocks away/);
    assert.equal(agent.history.facts.failures[0].code, 'out-of-reach');
    assert.ok(lines.some(l => /^\[result\] cmd=!attack args=\["animania:hen_rhode_island_red"\] ok=false code=out-of-reach /.test(l)));
});

test('K2: none of the type in sight: said, with the animals in sight', (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    w.addEntity({ name: 'animania:cow_holstein', type: 'mob', position: new Vec3(30, 64, 0) });
    const r = attackCanRun({ bot: w.bot }, HEN);
    assert.equal(r.code, 'none');
    assert.match(r.why, /^No animania:hen_rhode_island_red in sight \(64 blocks\)\. Animals in sight: animania:cow_holstein\.$/);
});

test('K2 dl17:1995: every one near given up as unreachable in the last 5 min: refused before anything runs, in attackNearest\'s words; a reachable one passes', (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    const ewe = w.addEntity({ name: 'animania:ewe_dorset', type: 'mob', position: new Vec3(10, 64, 0) });
    w.bot.rotnUnreachable = new Map([[ewe.id, Date.now() + 4 * 60_000]]);
    // dl17:1995's own words (the animal path's).
    assert.deepEqual(attackCanRun({ bot: w.bot }, 'animania:ewe_dorset'), { code: 'unreachable', why: 'Not attacking animania:ewe_dorset: the ones it could not reach in the last 5 min are left alone. Try another one, another place, or !forage.' });
    const z = w.addEntity({ name: 'zombie', type: 'mob', position: new Vec3(8, 64, 0) });
    w.bot.rotnUnreachable.set(z.id, Date.now() + 4 * 60_000);
    assert.match(attackCanRun({ bot: w.bot }, 'zombie').why, /^Not attacking zombie: the ones near could not be reached in the last 5 min\./, 'a hostile mob: attackNearest\'s words');
    w.addEntity({ name: 'animania:ewe_dorset', type: 'mob', position: new Vec3(12, 64, 0) });
    assert.equal(attackCanRun({ bot: w.bot }, 'animania:ewe_dorset'), null, 'another one is reachable: the perform picks it');
});

test('K2: the perform\'s refusals move to canRun with the same words; the task giver keeps today\'s overrides', (t) => {
    quiet(t);
    const bare = fakeWorld({ at: new Vec3(0, 64, 0), food: 18 });
    useRegistry(t, bare.bot);
    bare.addEntity({ name: 'animania:sow_old_spot', type: 'mob', position: new Vec3(5, 64, 0) });
    assert.deepEqual(attackCanRun({ bot: bare.bot }, 'animania:sow_old_spot'), { code: 'no-weapon', why: attackTexts.noWeapon('animania:sow_old_spot') });
    assert.equal(attackCanRun({ bot: bare.bot }, 'animania:sow_old_spot', { sender: 'Player1' }), null, 'a giver may hunt with no weapon (warned in perform)');
    const weak = fakeWorld({ at: new Vec3(0, 64, 0), food: 3, slots: { 36: ['spartanweaponry:club_wood', 1] } });
    __setRegistryForTest(weak.bot.registry);
    weak.addEntity({ name: 'animania:sow_old_spot', type: 'mob', position: new Vec3(5, 64, 0) });
    assert.equal(attackCanRun({ bot: weak.bot }, 'animania:sow_old_spot', { sender: 'Player1' })?.code, 'too-weak', 'too weak holds for a giver too, as before');
    assert.equal(attackCanRun({ bot: weak.bot }, 'animania:sow_old_spot').why, attackTexts.tooWeak('animania:sow_old_spot', 3));
});

test('K2: canRun is skipped mid-climb as for every command (K1 review 3); !attack and !forage have a synchronous canRun', (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0) });
    useRegistry(t, w.bot);
    w.bot.rotnClimbing = true;
    assert.equal(checkCanRun(cmd('!attack'), { bot: w.bot }, [HEN]), null);
    for (const name of ['!attack', '!forage']) assert.notEqual(cmd(name).canRun?.constructor.name, 'AsyncFunction', name);
});

// ---- !forage ----
test('K2 dl17:1359 -> 1449: a forage that found nothing remembers the spot; the model\'s next !forage within 24 blocks and 10 min is refused before anything runs; farther, later, or a giver\'s runs', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    const runs = [];
    const agent = agentFor(w.bot, runs);
    const first = await executeCommand(agent, '!forage');
    assert.deepEqual(runs, ['action:forage']);
    assert.match(first, /No ripe wild food within 24 blocks/);
    assert.equal(agent.history.facts.failures[0].code, 'nothing-ripe', 'recorded with its code (the regex never caught it: 0 of 8 in soak 17)');
    assert.ok(w.bot.rotnForageMiss);
    const again = await executeCommand(agent, '!forage');
    assert.deepEqual(runs, ['action:forage'], 'the second one never ran');
    assert.match(again, /^Not foraging: you foraged within 24 blocks of here \d+ s ago and found nothing ripe; it does not grow back that fast\. Go 24 or more blocks away first, or hunt \(!searchForEntity\)\.$/);
    assert.equal(agent.history.facts.failures.at(-1).code, 'foraged-here');
    assert.equal(forageCanRun({ bot: w.bot }, { sender: 'Player1' }), null, 'a giver\'s !forage runs');
    w.bot.entity.position = new Vec3(25, 64, 0);
    assert.equal(forageCanRun({ bot: w.bot }), null, '25 blocks away');
    w.bot.entity.position = new Vec3(3, 64, 0);
    w.bot.rotnForageMiss.at -= FORAGE_AGAIN.ms;
    assert.equal(forageCanRun({ bot: w.bot }), null, '10 min later');
});

test('K2 dl17:2786, 2850: the miss says what was seen and not taken (a wildberry bush not ripe, a brown mushroom forage never takes)', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    w.world.set(new Vec3(3, 64, 0), 'rustic:wildberry_bush', 0);
    w.world.set(new Vec3(4, 64, 2), 'rustic:wildberry_bush', 0);
    w.world.set(new Vec3(-2, 64, 1), 'brown_mushroom', 0);
    const r = await skills.forageNearbyResult(w.bot);
    assert.deepEqual([r.ok, r.code], [false, 'nothing-ripe']);
    assert.match(r.why, /^No ripe wild food within 24 blocks \(wildberry bushes with berries, ripe herbs, HarvestCraft gardens\)\. Seen, not taken: 2 rustic:wildberry_bush not ripe; 1 (minecraft:)?brown_mushroom \(forage never takes mushrooms\)\.$/, r.why);
});

test('K2: the hunger mode and the food run only set the spot (forageNearby is theirs too); forageNearby stays boolean', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    assert.equal(await skills.forageNearby(w.bot, { radius: 16 }), false);
    assert.equal(w.bot.rotnForageMiss.radius, 16, 'the run\'s own radius');
});

// #702 review 1: a forage that never scanned was recorded as a miss, and the model's next !forage there refused for 10 min.
test('#702 review 1: a forage stopped before it looked (keepGoing false at the start) is no miss: no spot, no nothing-ripe, no Recent failure', async (t) => {
    const lines = [];
    quiet(t, lines);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    w.bot.output = '';
    const r = await skills.forageNearbyResult(w.bot, { keepGoing: () => false });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'stopped');
    assert.equal(w.bot.rotnForageMiss ?? null, null, 'no spot to refuse');
    assert.match(w.bot.output, /Foraging stopped before any block \(stopped by its caller\)\./);
    assert.equal(forageCanRun({ bot: w.bot }), null, 'the next !forage runs');
});

test('#702 review 1: the first target interrupted is no miss either; the targets exhausted is (the K2 rule)', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), timeOfDay: 1000 });
    useRegistry(t, w.bot);
    w.world.set(new Vec3(1, 64, 0), 'harvestcraft:aridgarden', 0);
    w.bot.dig = () => { w.bot.interrupt_code = true; return Promise.reject(new Error('interrupted')); };
    w.bot.output = '';
    const r = await skills.forageNearbyResult(w.bot);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'interrupted', w.bot.output);
    assert.equal(w.bot.rotnForageMiss ?? null, null);
    assert.match(w.bot.output, /Foraging stopped before any block \(interrupted\)\./);
    // Nothing in the radius at all: the miss, as before.
    w.bot.interrupt_code = false;
    w.world.set(new Vec3(1, 64, 0), 'air', 0);
    const miss = await skills.forageNearbyResult(w.bot);
    assert.equal(miss.code, 'nothing-ripe');
    assert.ok(w.bot.rotnForageMiss);
});

// #702 review 2: the type-level refusals ran only within 24; beyond it any type got "Go to it first".
test('#702 review 2: beyond 24 the type-level refusals hold too (a bull, an enderman, a sow with no weapon); no "go to it" for a mob to keep away from', (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), food: 18 });
    useRegistry(t, w.bot);
    w.addEntity({ name: 'animania:bull_holstein', type: 'mob', position: new Vec3(40, 64, 0) });
    w.addEntity({ name: 'enderman', type: 'mob', position: new Vec3(0, 64, 40) });
    w.addEntity({ name: 'animania:sow_old_spot', type: 'mob', position: new Vec3(-40, 64, 0) });
    w.addEntity({ name: 'skeleton', type: 'mob', position: new Vec3(0, 64, -40) });
    w.addEntity({ name: 'zombie', type: 'mob', position: new Vec3(30, 64, 30) });
    assert.equal(attackCanRun({ bot: w.bot }, 'animania:bull_holstein').code, 'never-fight');
    assert.equal(attackCanRun({ bot: w.bot }, 'enderman').code, 'provoked-only');
    assert.equal(attackCanRun({ bot: w.bot }, 'animania:sow_old_spot').code, 'no-weapon');
    const sk = attackCanRun({ bot: w.bot }, 'skeleton');
    assert.equal(sk.code, 'out-of-reach');
    assert.match(sk.why, /It is a mob to keep away from \(take-cover\): do not go to it\.$/);
    assert.doesNotMatch(sk.why, /searchForEntity/);
    assert.match(attackCanRun({ bot: w.bot }, 'zombie').why, /Go to it first: !searchForEntity\("zombie", 64\), then !attack\.$/, 'a mob to fight: the hint, as before');
});

// Soak 20 (j:2061-2112): the flee reflex backed off from a creeper four times, the model sent !attack("creeper") twice,
// and the creeper exploded at 1.2 m (hurt 9, health 20 -> 11). The lead's answer 4: refused for the model; a giver runs.
test('soak 20 (#702 round 2): an exploding mob is refused for the model, near or far, before anything runs; "keep away from it" (no bow hint: the bot has no bow command)', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1], 10: ['bow', 1], 11: ['arrow', 16] } });
    useRegistry(t, w.bot);
    const c = w.addEntity({ name: 'creeper', type: 'mob', position: new Vec3(3, 64, 0) });
    const words = 'Not attacking creeper: it explodes when close (soak 20: hurt 9 at 1.2 m). Keep away from it; the bot backs off by itself.';
    assert.deepEqual(attackCanRun({ bot: w.bot }, 'creeper'), { code: 'explodes', why: words }, 'the same with a bow and arrows held');
    assert.equal(attackTexts.explodes('creeper'), words);
    const runs = [];
    const agent = agentFor(w.bot, runs);
    const reply = await executeCommand(agent, '!attack("creeper")');
    assert.deepEqual(runs, [], 'perform never ran (nothing running is stopped)');
    assert.equal(reply, words);
    c.position = new Vec3(40, 64, 0);
    assert.equal(attackCanRun({ bot: w.bot }, 'creeper').code, 'explodes', 'beyond 24 too (no "go to it")');
    assert.equal(attackCanRun({ bot: w.bot }, 'creeper', { sender: 'Player1' }).code, 'out-of-reach', 'a giver: not refused');
    assert.doesNotMatch(attackCanRun({ bot: w.bot }, 'creeper', { sender: 'Player1' }).why, /Go to it first/, 'and still no "go to it" for a mob to keep away from');
    c.position = new Vec3(3, 64, 0);
    assert.equal(attackCanRun({ bot: w.bot }, 'creeper', { sender: 'Player1' }), null, 'a giver\'s near one runs');
    // A zombie is not affected.
    const z = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1] } });
    __setRegistryForTest(z.bot.registry);
    z.addEntity({ name: 'zombie', type: 'mob', position: new Vec3(3, 64, 0) });
    assert.equal(attackCanRun({ bot: z.bot }, 'zombie'), null);
});

// #702 round 2 review 1: canRun is skipped during an escape climb (preconditions.js checkCanRun); the perform refuses too.
test('#702 round 2: !attack("creeper") during an escape climb (canRun skipped): the perform refuses it, no hit; a giver\'s goes on', async (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    w.addEntity({ name: 'creeper', type: 'mob', position: new Vec3(3, 64, 0) });
    w.bot.rotnClimbing = true;
    let hits = 0;
    w.bot.attack = () => { hits++; return Promise.resolve(); };
    const runs = [];
    const agent = agentFor(w.bot, runs);
    const reply = await executeCommand(agent, '!attack("creeper")');
    assert.deepEqual(runs, ['action:attack'], 'canRun skipped mid-climb: the perform ran');
    assert.match(reply, /Not attacking creeper: it explodes when close \(soak 20: hurt 9 at 1\.2 m\)\. Keep away from it; the bot backs off by itself\./);
    assert.equal(hits, 0, 'no hit');
    // A giver's !attack is not refused by the backstop (it goes on to the attack's own checks).
    w.bot.output = '';
    const giver = await executeCommand(agent, '!attack("creeper")', { sender: 'Player1' }).catch(e => String(e));
    assert.doesNotMatch(String(giver), /explodes when close/);
});

test('#702 review 3: an animal that hurt the bot, all given up as unreachable: the hostile path\'s words (the fight path, not the hunt)', (t) => {
    quiet(t);
    const w = fakeWorld({ at: new Vec3(0, 64, 0), slots: { 36: ['spartanweaponry:club_wood', 1] } });
    useRegistry(t, w.bot);
    const hen = w.addEntity({ name: HEN, type: 'mob', position: new Vec3(2, 64, 0) });
    w.bot.rotnUnreachable = new Map([[hen.id, Date.now() + 4 * 60_000]]);
    assert.match(attackCanRun({ bot: w.bot }, HEN).why, /the ones it could not reach in the last 5 min are left alone/, 'not hurt: the animal path');
    w.bot.lastDamageTime = Date.now();
    assert.match(attackCanRun({ bot: w.bot }, HEN).why, /the ones near could not be reached in the last 5 min/, 'hurt by it: the hostile path');
});
