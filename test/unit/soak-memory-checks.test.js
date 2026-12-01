// test/tools/soak-memory-checks.mjs: round 17 M's evidence checks 1-3 (I13-I15 of soak-invariants.mjs), on synthetic
// journals and the committed soak 16 one (offline: no server, no LLM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJournal, soakInvariants, render } from '../tools/soak-invariants.mjs';
import { memoryFactsCheck, wrongClaims, repeatedFailures, serverChat, itemMatches, sameItem, countClaims, executedCommands, factsFields } from '../tools/soak-memory-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const S16 = path.join(ROOT, 'test/evidence/g4/g4soak-16-20261125');
const L = (time, msg, date = '2026-11-25') => `${date}T${time}+00:00 node[1]: ${msg}`;
const REL = L('10:00:00', '[release] rotn-v0.1.23-0123456789ab');
const SV = (time, msg) => `[${time}] [Server thread/INFO] [net.minecraft.server.dedicated.DedicatedServer]: <<bot>> ${msg}`;
const J = (lines) => readJournal(lines.join('\n'));
const chatOf = (lines, server) => serverChat(server.join('\n'), J(lines)[0].t);
const facts = (time, ...parts) => L(time, `[memory] facts 999 chars: Facts from the game (computed now, not remembered): / ${parts.join(' / ')}`);

test('serverChat: the bot\'s chat lines with journal times, past midnight on the next day; not the join line', () => {
    const lines = [L('23:59:00', 'x', '2026-11-24')];
    const chat = chatOf(lines, [SV('23:59:30', 'agenda step rocks started: collect 6 rocks'), '[00:00:10] [Server thread/INFO] [net.minecraft.server.dedicated.DedicatedServer]: <FRCFLD> agenda done',
        '[00:00:11] [Server thread/INFO] [net.minecraft.server.dedicated.DedicatedServer]: <bot> joined the game']);
    assert.deepEqual(chat.map(c => [new Date(c.t).toISOString(), c.msg]), [['2026-11-24T23:59:30.000Z', 'agenda step rocks started: collect 6 rocks'], ['2026-11-25T00:00:10.000Z', 'agenda done']]);
    assert.deepEqual(serverChat(null, 1), []);
});

test('itemMatches: a claimed phrase names a state item (namespace, metadata and plurals aside)', () => {
    assert.equal(itemMatches('rocks', 'pyrotech_compat:rock_igneous:0'), true);
    assert.equal(itemMatches('metamorphic cobble', 'undergroundbiomes:metamorphic_cobble'), true);
    assert.equal(itemMatches('logs', 'log'), true);
    assert.equal(itemMatches('dirt piles', 'betterwithmods:dirt_pile'), true);
    assert.equal(itemMatches('sticks', 'stick'), true);
    assert.equal(itemMatches('cobble', 'cobblestone'), false);
    assert.equal(itemMatches('sticks', 'contenttweaker:broken_stick'), true); // a word of the id: counted with the sticks
});

test('I13 memory facts: each field against the state lines within 30 s; misses named; unverifiable without a state line; n/a with no facts line', () => {
    const lines = [
        REL,
        L('10:00:05', '[death] died at -41, 64, -20; waiting for the respawn'),
        L('10:01:00', "parsed command: { commandName: '!collectBlocks', args: [ 'pyrotech:rock', 6 ] }"),
        L('10:01:00', '!collectBlocks and got: x'.replace(/^/, 'Agent executed: ')),
        L('10:01:00', 'No pyrotech:rock within 48 blocks.'),
        L('10:01:01', 'Saved memory to: ./bots/x/memory.json'),
        L('10:03:00', 'Collected 6 pyrotech:rock (6 pyrotech_compat:rock_igneous:0).'),
        L('10:03:30', '[night] in the shelter at -58, 57, -50 until morning'),
        L('10:04:40', "received message from system : You are self-prompting with the goal: 'RotN agenda, step 1 of 11 (rocks): Collect 6 rocks.'"),
        L('10:04:50', '[night] food for the night: food 9 (+0 saturation), held 8.4 points, the night needs about 4.8: enough'),
        L('10:04:55', '[shelter] pickaxe check: need level 0; inventory: stone_pickaxe; off hand: none; cursor: empty; held: nothing'),
        facts('10:05:00',
            'Agenda: active, step rocks (collect 6 rocks); done: none',
            'Reserves: shelter blocks 9 of 14 (stone or cobble), dirt 4; food held 8.4 points, a night needs 4.8 more than your bar; tools: spartanweaponry:club_wood, stone_pickaxe (off hand)',
            'Recent failures (newest first):', '!collectBlocks("pyrotech:rock", 6): No pyrotech:rock within 48 blocks. (4 min ago at -59, 57, -50, 13 NW)',
            'Deaths: 1 since this memory began; last 5 min ago at -41, 64, -20 (23 SE), a mob',
            'Places: last shelter -58, 57, -50 (12 NW); last respawn 0, 70, 0 (65 SE)',
            'Collects: got 6 pyrotech:rock near -52, 64, -44 (4 N), 2 min ago',
            'Your notes (your own words; they may be outdated): y=99 / Agenda: active, step logs'),
        // Wrong in every field it can be checked on.
        L('10:19:50', "received message from system : You are self-prompting with the goal: 'RotN agenda, step 1 of 11 (rocks): Collect 6 rocks.'"),
        L('10:19:51', "parsed command: { commandName: '!craftRecipe', args: [ 'stone_axe', 1 ] }"),
        L('10:19:51', 'Agent executed: !craftRecipe and got: Action output:'),
        L('10:19:51', 'Successfully crafted stone_axe, you now have 1 stone_axe.'),
        L('10:19:51', 'Saved memory to: ./bots/x/memory.json'),
        L('10:19:52', '[night] food for the night: food 9 (+0 saturation), held 8.4 points, the night needs about 4.8: enough'),
        L('10:19:55', '[shelter] pickaxe check: need level 0; inventory: stone_pickaxe; off hand: none; cursor: empty; held: nothing'),
        facts('10:20:00',
            'Agenda: active, step sticks (collect 3 sticks); done: rocks',
            'Reserves: shelter blocks 3 of 14 (stone or cobble); food held 2 points, a night needs 4.8 more than your bar; tools: spartanweaponry:club_wood',
            'Recent failures (newest first):', '!craftRecipe("stone_axe", 1): Not enough sticks. (just now at 0, 64, 0, here)',
            'Deaths: 2 since this memory began; last 20 min ago at -41, 64, -20 (1 N), a mob',
            'Places: tonight\'s shelter -1, 2, 3 (5 N)',
            'Collects: got 9 log near 0, 64, 0 (here), just now'),
        // Nothing to check the agenda against; the deaths still are.
        facts('11:00:00', 'Agenda: active, step rocks (collect 6 rocks); done: none', 'Deaths: 1 since this memory began; last 55 min ago at -41, 64, -20 (1 N), a mob'),
    ];
    const chat = chatOf(lines, [SV('10:04:45', 'agenda step shelter_blocks: the scripted job ended: +4 shelter blocks (9 of 14; short)')]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual([r.factsLines, r.fields, r.matches, r.misses, r.unverifiable, r.share], [3, 19, 12, 7, 2, 63.2]);
    const f = (match, miss, unverifiable, trivial = 0) => ({ match, miss, unverifiable, trivial });
    assert.deepEqual(r.byField, {
        agenda: f(1, 1, 1), deaths: f(2, 1, 0), 'last death': f(3, 0, 0), shelter: f(1, 1, 0), pickaxe: f(1, 1, 0), 'food held': f(1, 1, 0),
        'shelter blocks': f(1, 0, 1), failure: f(1, 1, 0), collect: f(1, 1, 0),
    });
    assert.deepEqual(r.missesFirst.map(m => m.field), ['agenda', 'deaths', 'shelter', 'pickaxe', 'food held', 'failure', 'collect']);
    assert.deepEqual(r.missesFirst[0], { t: '10:20:00', line: 20, field: 'agenda', said: 'sticks', state: 'rocks' });
    // #650 review 10: the gate per field (0 misses with at least 5 non-trivial samples) and overall.
    assert.equal(r.gateByField['last death'].verdict, 'too few');
    assert.equal(r.gateByField.agenda.verdict, 'fail');
    assert.equal(r.gate, 'fail');
    // The notes are the model's words: not parsed, even when they look like a field.
    assert.equal(factsFields('Facts from the game (computed now, not remembered): / Your notes (your own words; they may be outdated): x / Agenda: active, step logs (x)').agenda, null);
    assert.equal(memoryFactsCheck(J([REL, L('10:00:01', 'x')]), []), null);
});

test('#650 review 4, 5, 8, 9, 10: the shelter lines and nights, the scripted-job agenda line, a player-typed command, the fresh memory, the gate', () => {
    const shelterAt = (time, cell) => facts(time, 'Agenda: active, step shelter_blocks (keep 14 blocks); done: rocks', `Places: tonight's shelter ${cell} (here)`);
    const lines = [
        REL,
        L('10:00:00', '[night] sunset is near: building a shelter'),
        L('10:00:05', '[night] in the shelter at 1, 60, 1 until morning'),
        L('10:05:00', '[night] moved into the side pocket: in the shelter at 2, 59, 1, the cells behind sealed'),
        shelterAt('10:05:10', '2, 59, 1'),
        L('10:06:00', '[night] a troll (digs through anything) 1.2 blocks from the shelter at 2, 59, 1: burrowing away from it'),
        L('10:06:02', '[night] burrowed 2 steps into 3, 58, 1; holding or repairing there'),
        shelterAt('10:06:10', '3, 58, 1'),
        L('10:07:00', '[night] back in the shelter at 3, 58, 1: closing it again'),
        shelterAt('10:07:10', '1, 60, 1'), // a miss: the old cell
        L('10:20:00', '[night] morning: left the shelter at 3, 58, 1 on the side away from a zombie at 3, 58, 9; back to work'),
        // Night 2: no shelter line; the morning takes the bot's cell (a position line before it).
        L('10:30:00', '[night] sunset is near: building a shelter'),
        shelterAt('10:31:00', '3, 58, 1'), // last night's cell, no line yet tonight: unverifiable
        L('10:40:00', '- Position: x: 7.50, y: 64.00, z: 7.50'),
        L('10:50:00', '[night] morning: the bot is out in the open; back to work'),
        facts('10:50:20', 'Agenda: active, step shelter_blocks (keep 14 blocks); done: rocks', 'Places: last shelter 7, 64, 7 (here)'),
        // A failure of a command typed by a player (no `Agent executed` line): unverifiable, not a miss.
        facts('10:55:00', 'Recent failures (newest first):', '!goToPlayer("JQDAW", 3): Could not find JQDAW. (2 min ago at 0, 64, 0, here)'),
    ];
    const chat = chatOf(lines, [SV('10:05:05', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'), SV('10:50:10', 'agenda step shelter_blocks started: keep 14 blocks')]);
    const r = memoryFactsCheck(J(lines), chat);
    const f = (match, miss, unverifiable, trivial = 0) => ({ match, miss, unverifiable, trivial });
    assert.deepEqual(r.byField.shelter, f(3, 1, 1));
    // The scripted-job line at 10:05:05 names shelter_blocks (the agenda is active), and it is the latest agenda source for
    // 10:05:10, 10:06:10 and 10:07:10 (soak 17 A1: the state at the facts line's time); 10:31:00 is over bracketMin after
    // it (unverifiable); the start line at 10:50:10 for 10:50:20.
    assert.deepEqual(r.byField.agenda, f(4, 0, 1));
    assert.deepEqual(r.byField.failure, f(0, 0, 1));
    // No death so far: "0 = 0" is right but no evidence (trivial), so the deaths field has 0 samples.
    assert.deepEqual(r.byField.deaths, f(6, 0, 0, 6));
    assert.deepEqual(r.gateByField.deaths, { samples: 0, verdict: 'too few' });
    assert.equal(r.gate, 'fail'); // the shelter miss
    // A memory carried over from before the soak: the death count is unverifiable.
    // #650 round 2: state_report.js writes absent, the turns, or corrupt; anything but absent is carried over.
    for (const v of ['12', 'corrupt']) {
        const carried = memoryFactsCheck(J([REL, L('10:00:01', `[state] <bot> at start: tasks=absent agenda=absent memory=${v}`), facts('10:01:00', 'Deaths: 3 since this memory began')]), []);
        assert.deepEqual(carried.byField.deaths, f(0, 0, 1), v);
    }
    const fresh = memoryFactsCheck(J([REL, L('10:00:01', '[state] <bot> at start: tasks=absent agenda=absent memory=absent'), facts('10:01:00', 'Deaths: 3 since this memory began')]), []);
    assert.deepEqual(fresh.byField.deaths, f(0, 1, 0));
    // Enough samples and no miss: pass.
    const ok = memoryFactsCheck(J([REL, ...[1, 2, 3, 4, 5].map(k => L(`10:0${k}:00`, `received message from system : You are self-prompting with the goal: 'RotN agenda, step 1 of 11 (rocks): x'`)),
        ...[1, 2, 3, 4, 5].map(k => facts(`10:0${k}:05`, 'Agenda: active, step rocks (collect 6 rocks); done: none'))]), []);
    assert.deepEqual([ok.gateByField.agenda, ok.gate], [{ samples: 5, verdict: 'pass' }, 'too few']); // deaths: 0 samples
});

test('I14 wrong-state claims: y against a position line, counts against the inventory, "you now have" or a collect, steps against the agenda', () => {
    const lines = [
        REL,
        L('10:00:09', 'You have reached at 5, 80, 5.'), // the goal's cell, not the bot's (#650 review 2)
        L('10:00:10', '- Position: x: 5.50, y: 64.00, z: 5.50'),
        L('10:00:20', 'Generated response: I\'m at y=64 now. !collectBlocks("pyrotech:rock", 6)'),
        L('10:00:25', 'Generated response: Up to y=70 with 16 piles.'),
        L('10:00:26', 'Generated response: Heading for the surface (y=80). !newAction("dig to y=80 then 1) stop at y=12")'),
        L('10:00:27', 'Generated response: The rocks are at ground level (~y=50).'),
        L('10:02:00', 'Generated response: Up to y 70.'),
        L('10:03:00', 'Collected 4 pyrotech:rock (4 pyrotech_compat:rock_igneous:0).'),
        L('10:03:01', 'INVENTORY'),
        L('10:03:01', '- pyrotech_compat:rock_igneous:0: 3'),
        L('10:03:01', '- pyrotech_compat:rock_sedimentary:0: 2'),
        L('10:03:01', '- stick: 5'),
        L('10:03:05', 'Generated response: Got 4 rocks so far and I have 5 sticks.'),
        L('10:03:06', 'Generated response: I have 7 sticks.'),
        L('10:03:07', 'Generated response: I have 3 cobble.'),
        L('10:03:08', 'Successfully crafted stick, you now have 9 stick.'),
        L('10:03:09', 'Generated response: I have 9 sticks now.'),
        L('10:03:10', 'Generated response: Got 4 rocks!'),
        L('10:04:00', "received message from system : You are self-prompting with the goal: 'RotN agenda, step 9 of 11 (stone_pickaxe): Craft a stone pickaxe.'"),
        L('10:04:10', 'Generated response: Step 9 done!'),
        L('10:05:00', 'Generated response: Steps 1-10 done.'),
        L('10:05:05', 'Generated response: The step stone_axe done too.'),
        L('10:05:06', 'Generated response: The step is done.'),
    ];
    const r = wrongClaims(J(lines), chatOf(lines, [SV('10:04:20', 'agenda step stone_pickaxe done')]));
    // "Got 4 rocks so far": the total held (5), not the collect's 4 (#650 review 7); "Got 4 rocks!": the collect agrees.
    // "Up to y=70 with 16 piles" holds a count claim too (no listing then: unverifiable).
    assert.deepEqual(r.byKind, { y: [1, 1, 1], count: [3, 2, 2], step: [1, 2, 0] });
    assert.deepEqual([r.replies, r.claimReplies, r.claims, r.wrong, r.unverifiable], [14, 11, 13, 5, 3]);
    assert.deepEqual(r.wrongFirst.map(w => [w.t, w.kind, w.said, w.state]), [
        ['10:00:25', 'y', 'y 70', '64'], ['10:03:05', 'count', '4 rocks', 5], ['10:03:06', 'count', '7 sticks', 5], ['10:05:00', 'step', 'steps 1-10 done', 'stone_axe'], ['10:05:05', 'step', 'step stone_axe done', undefined],
    ]);
    assert.equal(r.handSample.length, 11);
    // The sample is every k-th claim reply: the same journal gives the same sample.
    assert.deepEqual(wrongClaims(J(lines), []).handSample.map(h => h.line), r.handSample.map(h => h.line));
});

test('countClaims (#650 review 6): lists, "on hand", "now", "(N total now)"; not "got 6 already" or "3 more"', () => {
    const c = (t) => countClaims(t).map(x => `${x.n} ${x.phrase} ${x.mode}`);
    assert.deepEqual(c('Got 6 already, need ~8 more.'), []);
    assert.deepEqual(c('I have 19 rocks and 9 cobble (+1 chalk cobble).'), ['19 rocks held', '9 cobble held', '1 chalk cobble held']);
    assert.deepEqual(c('That leaves 13 cobble on hand.'), ['13 cobble held']);
    assert.deepEqual(c('Crafted: 25 planks now.'), ['25 planks held']);
    assert.deepEqual(c('Got 8 fresh rocks (27 total now).'), ['8 rocks got', '27 rocks held']);
    assert.deepEqual(c('Got 3 more cobble (siltstone).'), []);
    assert.deepEqual(c('Up to y=60 with 16 piles.'), ['16 piles got']);
    assert.deepEqual(c('Got 4 rocks so far.'), ['4 rocks held']);
    assert.equal(sameItem('sticks', 'stick'), true);
    // #650 round 2: the metadata goes before the namespace ("dirt:0" is dirt).
    assert.equal(sameItem('dirt', 'dirt:0'), true);
    assert.equal(sameItem('dirt', 'minecraft:dirt:0'), true);
    assert.equal(itemMatches('dirt', 'dirt:0'), true);
    assert.equal(sameItem('axes', 'pyrotech:crude_axe'), false);
});

test('I14 (#650 review 1, 2, 7): a listing after the reply with no change between; the y bracket; a closer-named item not summed', () => {
    const lines = [
        REL,
        L('10:00:00', '- Position: x: 0.50, y: 56.00, z: 0.50'),
        L('10:05:00', 'Generated response: Up to y=60 with 16 piles. Crafting them: !craftRecipe("dirt", 4)'),
        L('10:05:00', "parsed command: { commandName: '!craftRecipe', args: [ 'dirt', 4 ] }"),
        L('10:05:00', 'Agent executed: !craftRecipe and got: Action output:'),
        L('10:05:00', 'Could not craft dirt: the craft failed (Error: missing ingredient).'),
        L('10:05:01', 'Saved memory to: ./bots/x/memory.json'),
        L('10:05:10', 'INVENTORY'),
        L('10:05:10', '- betterwithmods:dirt_pile: 16'),
        L('10:05:10', '- undergroundbiomes:metamorphic_cobble:6: 9'),
        L('10:05:10', '- contenttweaker:chalk_cobble:0: 1'),
        L('10:05:20', 'Generated response: I have 9 cobble (+1 chalk cobble).'),
        L('10:06:05', '[night] in the shelter at 0, 57, 0 until morning'),
        L('10:10:00', 'Generated response: I have 13 cobble now: !craftRecipe("cobblestone", 1)'),
        L('10:10:01', "parsed command: { commandName: '!craftRecipe', args: [ 'cobblestone', 1 ] }"),
        L('10:10:01', 'Agent executed: !craftRecipe and got: Action output:'),
        L('10:10:01', 'Successfully crafted undergroundbiomes:metamorphic_cobble:6 from your rocks, you now have 10 undergroundbiomes:metamorphic_cobble:6.'),
        L('10:10:02', 'Saved memory to: ./bots/x/memory.json'),
        L('10:10:10', 'INVENTORY'),
        L('10:10:10', '- undergroundbiomes:metamorphic_cobble:6: 10'),
    ];
    const r = wrongClaims(J(lines), []);
    // y 60 against 56 before and 57 after (within 10 min, agreeing within 1): wrong. 16 piles: the listing after the
    // failed craft agrees. 9 cobble: the chalk cobble is the other claim's. 13 cobble: the listing after a craft that
    // worked is no evidence, so unverifiable.
    assert.deepEqual(r.wrongFirst.map(w => [w.t, w.said, w.state]), [['10:05:00', 'y 60', '56,57']]);
    assert.deepEqual(r.byKind, { y: [0, 1, 0], count: [3, 0, 1], step: [0, 0, 0] });
});

test('I15 repeated failures: the same command and args failing again within 10 min; inMemory when a facts line named it between', () => {
    const fail = (time, args = "'pyrotech:rock', 6") => [
        L(time, `parsed command: { commandName: '!collectBlocks', args: [ ${args} ] }`),
        L(time, 'Agent executed: !collectBlocks and got: Action output:'),
        L(time, 'Collected 0 pyrotech:rock.'),
        L(time, 'Saved memory to: ./bots/x/memory.json'),
    ];
    const stone = (time) => [
        L(time, 'parsed command: {'), L(time, "  commandName: '!collectBlocks',"), L(time, "  args: [ 'undergroundbiomes:metamorphic_stone', 1 ]"), L(time, '}'),
        L(time, 'Agent executed: !collectBlocks and got: Action output:'),
        L(time, 'Failed to collect undergroundbiomes:metamorphic_stone: needs a better tool (Tool Progression): the tool you have cannot break it.'),
        L(time, 'selected examples:'),
    ];
    const surface = (time) => [
        L(time, "parsed command: { commandName: '!goToSurface', args: [] }"),
        L(time, 'Agent executed: !goToSurface and got: Action output:'),
        L(time, 'You are trapped at 9, 68, -63: no walkable way to open ground within 8 blocks.'),
        L(time, 'Saved memory to: ./bots/x/memory.json'),
    ];
    const lines = [
        REL, ...fail('10:01:00'), ...fail('10:05:00'),
        facts('10:06:00', 'Recent failures (newest first):', '!collectBlocks("pyrotech:rock", 6): Collected 0 pyrotech:rock. (1 min ago at 0, 64, 0, here)'),
        ...fail('10:08:00'), ...fail('10:30:00'), ...fail('10:31:00', "'pyrotech:rock', 8"),
        ...stone('10:40:00'), ...stone('10:41:00'),
        ...surface('10:45:00'), facts('10:46:00', 'Recent failures (newest first):', '!goToSurface: You are trapped at 9, 68, -63. (1 min ago at 9, 68, -63, here)'), ...surface('10:47:00'),
        L('10:41:01', "parsed command: { commandName: '!stats', args: [] }"), L('10:41:01', 'Agent executed: !stats and got:'), L('10:41:01', 'STATS'),
        L('11:00:00', 'x'),
    ];
    const cmds = executedCommands(J(lines));
    assert.deepEqual(cmds.map(c => [c.key, c.failed]).slice(-3), [['!goToSurface()', true], ['!goToSurface()', true], ['!stats()', false]]);
    const r = repeatedFailures(J(lines));
    // #650 review 3: a command with no args is in the memory as "!goToSurface: why".
    assert.deepEqual([r.count, r.failures, r.inMemory, r.perHour, r.within30, r.within60], [4, 9, 2, 4, 5, 5]);
    assert.deepEqual(r.first.map(x => [x.t, x.inMemory]), [['10:05:00', false], ['10:08:00', true], ['10:41:00', false], ['10:47:00', true]]);
});

test('soak 15 (#650 rounds 1 and 2): 3 wrong claims, at lines 115, 1294 and 1574; 1391 "16 dirt" is right (dirt, not the piles)', () => {
    const E15 = path.join(ROOT, 'test/evidence/g4/g4soak-15-20261124');
    const lines = J([fs.readFileSync(path.join(E15, 'driver.log'), 'utf8')]);
    const r = wrongClaims(lines, serverChat(fs.readFileSync(path.join(E15, 'server.log'), 'utf8'), lines[0].t));
    assert.deepEqual(r.wrongFirst.map(w => [w.line, w.said, String(w.state)]), [[115, '4 rocks', '5'], [1294, 'y 60', '56,57'], [1574, '13 cobble', '10']]);
    assert.ok(r.handSample.some(h => h.line === 1391));
    const inv = lines.filter(l => l.n > 1391 && l.n < 1420 && /^- (dirt:0|betterwithmods:dirt_pile:0?): \d+$/.test(l.msg)).map(l => l.msg);
    assert.ok(inv.length >= 1, 'the listing that 1391 is checked against');
    assert.equal(r.byKind.count[1], 2);
});

test('soak 16: the M baseline (no facts lines: I13 n/a; I14 and I15 counted; check 5 the share and USD per hour)', () => {
    const r = soakInvariants(fs.readFileSync(path.join(S16, 'driver.log'), 'utf8'), { serverText: fs.readFileSync(path.join(S16, 'server.log'), 'utf8') });
    assert.equal(r.I13, null);
    assert.deepEqual([r.I14.replies, r.I14.claims, r.I14.wrong, r.I14.unverifiable], [94, 7, 0, 2]);
    assert.deepEqual([r.I15.count, r.I15.failures, r.I15.within30, r.I15.within60], [0, 12, 0, 3]);
    assert.deepEqual([r.I11.share, r.I11.usd, r.I11.usdPerHour, r.I11.skipped], [33.6, 0.056454, 0.02814, 0]);
    const text = render(r, 'g4soak-16-20261125');
    assert.match(text, /- I13 memory-facts: n\/a/);
    assert.match(text, /- I14 wrong-state claims: 0 of 7 claims wrong \(2 unverifiable\) in 7 of 94 replies/);
    assert.match(text, /- I15 repeated failures: 0 repeats within 10 min of the same failure \(0\/h; 0 after a facts line named it\) of 12 failed commands; within 30 min 0, within 60 min 3/);
    assert.match(text, /M4 check 5: summaries 33\.6% of USD 0\.056454 \(USD 0\.02814\/h of journal\); 0 chunks cut with no summary call/);
});

test('soak 17 (#661): the agenda at the facts line\'s time (A1, A3), a job line after agenda done is no step (A2), "done (…), step X" (A4), stale steps and "active, all steps done"', () => {
    const ag = (time, text) => facts(time, `Agenda: ${text}`);
    const lines = [
        REL,
        ag('17:17:05', 'active, all steps done; done: none'), // wrong: nothing done yet (#661 review 1)
        ag('17:20:05', 'active, step shelter_blocks (keep 14 blocks); done: sticks, logs'), // A1: the start 31 s before
        ag('17:21:24', 'active, step first_plank (make the first plank); done: rocks'), // A1: began 48 s before
        L('17:22:06', 'Agent executed: !agenda and got: agenda: active, step stone_pickaxe (craft a stone pickaxe); done: rocks'),
        ag('17:22:20', 'active, step stone_pickaxe (craft a stone pickaxe); done: rocks, stone_pickaxe'), // stale: done at 17:22:15
        ag('17:29:41', 'active, step shelter_blocks (keep 14 blocks); done: rocks'), // A1: agenda done 1 s later
        ag('18:00:20', 'done (before night it still keeps the shelter blocks), all steps done; done: rocks'), // A2
        ag('18:06:50', 'done (before night it still keeps the shelter blocks), all steps done; done: rocks'), // A3: re-opened 29 s later
        L('18:09:59', 'Agent executed: !agenda and got: agenda: done (before night it still keeps the shelter blocks), step shelter_blocks (keep 14 blocks); done: rocks'),
        ag('18:10:35', 'done (before night it still keeps the shelter blocks), step shelter_blocks (keep 14 blocks); done: rocks'), // A4
    ];
    const chat = chatOf(lines, [
        SV('17:19:34', 'agenda step shelter_blocks started: keep 14 blocks'), SV('17:20:06', 'agenda step rocks started: collect 6 rocks'),
        SV('17:20:36', 'agenda step first_plank started: make the first plank'), SV('17:21:33', 'agenda step first_plank done'),
        SV('17:21:33', 'agenda step crafting_tools started: craft Crafting Tools'), SV('17:22:15', 'agenda step stone_pickaxe done'),
        SV('17:26:36', 'agenda step shelter_blocks started: keep 14 blocks'), SV('17:29:42', 'agenda done'),
        SV('17:59:20', 'agenda standing goal started (day 1)'), SV('18:00:47', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'),
        SV('18:07:19', 'agenda step shelter_blocks started: keep 14 blocks'), SV('18:09:48', 'agenda step shelter_blocks started: keep 14 blocks'),
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.agenda, { match: 6, miss: 2, unverifiable: 0, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said, m.state]), [['17:17:05', 'active, all steps done', 'done: none'], ['17:22:20', 'stone_pickaxe', 'stone_pickaxe done']]);
});

test('soak 17 (#661): shelter blocks before a later job (S1), the standing goal\'s numbers unless a pickup lands between, the pickaxe by day', () => {
    const res = (time, blocks, held, tools) => facts(time, `Reserves: shelter blocks ${blocks} of 14 (stone or cobble); food held ${held} points, a night needs 0 more than your bar; ${tools}`);
    const goal = (time, held, blocks) => L(time, `received message from system : You are self-prompting with the goal: 'Standing goal (the agenda is done): keep food worth at least 12 points (you hold ${held}) and 14 blocks for the night's shelter and its repairs (you have ${blocks}; cobblestone first); keep a weapon'`);
    const lines = [
        REL,
        L('17:21:32', 'INVENTORY'), L('17:21:32', '- stick: 3'), L('17:21:32', 'WEARING: Nothing'),
        res('17:21:40', 0, 10.2, 'tools: spartanweaponry:club_wood (off hand)'), // no pickaxe: the listing shows the hands
        L('17:22:20', 'Successfully crafted stone_pickaxe, you now have 1 stone_pickaxe.'),
        res('17:22:21', 0, 10.2, 'tools: stone_pickaxe (off hand)'),
        L('17:28:24', 'INVENTORY'), L('17:28:24', '- stick: 3'), L('17:28:24', 'IN THE OFF HAND: 1 stone_pickaxe (kept at a death; taken back when a dig needs it)'),
        goal('17:59:20', 10.2, 5),
        res('17:59:20', 5, 10.2, 'tools: stone_pickaxe (off hand)'), // S1: the job at 17:59:35 ends with 6 (+1)
        L('18:06:10', '[tool] stone_pickaxe broke (used up) on undergroundbiomes:metamorphic_stone at 78, 44, 71'),
        res('18:06:14', 9, 13.3, 'tools: stone_axe (off hand)'),
        L('18:07:18', '[pickaxe] made a stone pickaxe (stick x1, stone_pickaxe x1)'),
        res('18:07:34', 9, 13.3, 'tools: stone_pickaxe, stone_axe (off hand)'),
        L('18:09:45', '[death] died at 80, 61, 72; waiting for the respawn'),
        res('18:10:03', 0, 0, 'tools: stone_axe, stone_pickaxe'), // after a death, until the next count: unverifiable
        L('18:38:40', 'Foraged 1 block: got 1 harvestcraft:turnipitem, 1 harvestcraft:zucchiniitem.'),
        goal('18:38:40', 2.3, 0), // built before the pickup counted: no evidence
        res('18:38:41', 0, 4.3, 'tools: stone_axe, stone_pickaxe'),
        res('18:41:48', 0, 20.9, 'tools: stone_axe, stone_pickaxe'), // S1: the job at 18:41:51 ends +14 (14 of 14)
    ];
    const chat = chatOf(lines, [
        SV('17:59:35', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'), SV('17:59:41', 'agenda step shelter_blocks: the scripted job ended: +1 shelter blocks (6 of 14; stopped); stopped early: not counted'),
        SV('18:41:51', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'), SV('18:41:57', 'agenda step shelter_blocks: the scripted job ended: +14 shelter blocks (14 of 14; enough)'),
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    const f = (match, miss, unverifiable) => ({ match, miss, unverifiable, trivial: 0 });
    assert.deepEqual(r.byField.pickaxe, f(5, 0, 3)); // 17:21:40, 17:22:21, 17:59:20, 18:06:14, 18:07:34; after the death unknown
    assert.deepEqual(r.byField['shelter blocks'], f(2, 0, 6)); // 17:59:20 (job and goal), 18:41:48 (14 - 14)
    assert.deepEqual(r.byField['food held'], f(1, 0, 7)); // 17:59:20 from the goal; 18:38:41's goal lagged the pickup
    // A wrong pickaxe is a miss.
    const unknown = memoryFactsCheck(J([REL, L('18:06:10', '[tool] stone_pickaxe broke (used up) on stone at 1, 2, 3'), res('18:06:20', 0, 0, 'tools: stone_pickaxe (off hand)')]), []);
    assert.equal(unknown.byField.pickaxe.unverifiable, 1); // a break with no count before it: unknown
    const shown = [L('17:59:00', 'INVENTORY'), L('17:59:00', '- stick: 3'), L('17:59:00', 'WEARING: Nothing')];
    const wrong2 = memoryFactsCheck(J([REL, ...shown, L('18:00:00', 'Successfully crafted stone_pickaxe, you now have 1 stone_pickaxe.'), L('18:06:10', '[tool] stone_pickaxe broke (used up) on stone at 1, 2, 3'),
        res('18:06:20', 0, 0, 'tools: stone_pickaxe (off hand)')]), []);
    assert.deepEqual(wrong2.byField.pickaxe, f(0, 1, 0));
    // With no listing first, a craft and its break leave the other kinds unknown: no evidence for "none".
    const noList = memoryFactsCheck(J([REL, L('18:00:00', 'Successfully crafted stone_pickaxe, you now have 1 stone_pickaxe.'), L('18:06:10', '[tool] stone_pickaxe broke (used up) on stone at 1, 2, 3'),
        res('18:06:20', 0, 0, 'tools: stone_axe (off hand)')]), []);
    assert.deepEqual(noList.byField.pickaxe, f(0, 0, 1));
    // #662 review 5: per kind. An iron pickaxe in the listing, a stone one crafted and broken: still a pickaxe.
    const kinds = [L('17:59:00', 'INVENTORY'), L('17:59:00', '- iron_pickaxe: 1'), L('17:59:00', 'WEARING: Nothing'),
        L('18:00:00', 'Successfully crafted stone_pickaxe, you now have 1 stone_pickaxe.'), L('18:06:10', '[tool] stone_pickaxe broke (used up) on stone at 1, 2, 3')];
    assert.deepEqual(memoryFactsCheck(J([REL, ...kinds, res('18:06:20', 0, 0, 'tools: iron_pickaxe')]), []).byField.pickaxe, f(1, 0, 0));
    assert.deepEqual(memoryFactsCheck(J([REL, ...kinds, res('18:06:20', 0, 0, 'tools: stone_axe')]), []).byField.pickaxe, f(0, 1, 0));
});

test('I14 (#661, soak 17 18:06:20): "up from y=25 to y=44" claims y 44, not 25; "up to y=60" is still a claim', () => {
    const lines = [REL, L('18:06:14', '- Position: x: 78.5, y: 44.0, z: 70.5'), L('18:06:20', "Generated response: Getting there — I'm up from y=25 to y=44. Retrying the climb: !goToSurface"),
        L('18:06:30', 'Generated response: Up to y=44 now.')];
    const r = wrongClaims(J(lines), []);
    assert.deepEqual([r.claims, r.wrong, r.byKind.y], [2, 0, [2, 0, 0]]);
});

// Soak 18 (2026-11-27): the I13 checker artefacts B1-B3, #675's merged failures, and I15's plans asked again after a
// defer. The lines are soak 18's (driver.log line numbers in the comments), with fewer fields.
const D18 = '2026-11-27';
const L18 = (time, msg) => L(time, msg, D18);
const F18 = (time, ...parts) => L18(time, `[memory] facts 999 chars: Facts from the game (computed now, not remembered): / ${parts.join(' / ')}`);
const REL18 = L18('20:51:31', '[release] rotn-v0.1.24-5baf67322c53');

test('soak 18 (B1): an agenda source in the facts line\'s own second is unverifiable; one a second later still a miss', () => {
    const lines = [
        REL18,
        F18('20:53:22', 'Agenda: active, step weapon (hold a weapon for the night); done: sticks, logs'), // 112
        F18('20:55:13', 'Agenda: active, step crude_axe (craft a crude axe); done: rocks, sticks, logs'), // 244
        F18('20:57:00', 'Agenda: active, step crude_axe (craft a crude axe); done: rocks, sticks, logs'), // control: crafting_tools started 1 s after it (within agendaAfterS), not in its second
    ];
    const chat = chatOf(lines, [
        SV('20:51:47', 'agenda step weapon started: hold a weapon for the night'),
        SV('20:53:22', 'agenda step food: the scripted job (run 1 of 4 today)'), // server.log:69, the same second as 112
        SV('20:55:07', 'agenda step crude_axe started: craft a crude axe'),
        SV('20:55:13', 'agenda step crude_axe done'), SV('20:55:13', 'agenda step first_plank started: make the first plank'),
        SV('20:57:01', 'agenda step crafting_tools started: craft Crafting Tools'), // control: 1 s after, within agendaAfterS
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.agenda, { match: 0, miss: 1, unverifiable: 2, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['20:57:00', 'crude_axe']]);
});

test('soak 18 (B2): the job\'s end count plus the cobble crafts after it; a shortened output or an unknown gain stops the chain', () => {
    const res = (time, n) => F18(time, `Reserves: shelter blocks ${n} of 14 (stone or cobble), dirt 15; food held 18.1 points, a night needs 0 more than your bar; tools: stone_pickaxe (off hand)`);
    const craft = (time, n, item, now) => [
        L18(time, 'Agent executed: !craftRecipe and got: Action output:'),
        L18(time, `Cobblestone from your rocks: ${n} ${item} (4 pyrotech_compat:rock_igneous:0 each).`),
        L18(time, `Successfully crafted ${item} from your pyrotech_compat:rock_igneous:0 rocks, you now have ${now} ${item}.`),
    ];
    const lines = [
        REL18,
        ...craft('20:59:38', 6, 'undergroundbiomes:igneous_cobble:0', 6), // 642, 643
        res('20:59:41', 13), // 653: 7 (the job) + 6
        res('20:59:45', 7), // the job's count is stale after the craft: a miss
        L18('20:59:50', 'Agent executed: !craftRecipe and got: Action output:'),
        L18('20:59:50', 'Cobblestone from your rocks: 1 undergroundbiomes:igneous_cobble:2 (4 pyrotech_compat:rock_igneous:2 each).'),
        L18('20:59:50', 'Could not craft undergroundbiomes:igneous_cobble:2: the craft gave no undergroundbiomes:igneous_cobble:2.'), // 2147: no gain
        res('20:59:52', 13),
        L18('21:00:20', 'Agent executed: !craftRecipe and got: Action output is very long (517 chars) and has been shortened.'), // 1624
        L18('21:00:20', 'Successfully crafted contenttweaker:chalk_cobble:0 from your pyrotech_compat:rock_sedimentary:0 rocks, you now have 1 contenttweaker:chalk_cobble:0.'),
        res('21:00:25', 14), // after a shortened output: unverifiable
    ];
    const chat = chatOf(lines, [SV('20:56:40', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'), SV('20:59:18', 'agenda step shelter_blocks: the scripted job ended: +7 shelter blocks (7 of 14; short)')]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField['shelter blocks'], { match: 2, miss: 1, unverifiable: 1, trivial: 0 });
    assert.deepEqual(r.missesFirst.filter(m => m.field === 'shelter blocks').map(m => [m.t, m.said]), [['20:59:45', 7]]);
});

test('soak 18 (B3): a collect with no `Collected` line is unverifiable while a scripted job ran or an output was shortened; else a miss', () => {
    const col = (time, n) => F18(time, `Collects: got ${n} pyrotech:rock near -46, 80, -164 (here), just now`);
    const lines = [
        REL18,
        col('20:59:20', 54), // 590: the shelter-blocks job (20:56:40-20:59:18) collected them
        L18('21:35:46', 'Agent executed: !collectBlocks and got: Action output is very long (4929 chars) and has been shortened.'), // 1452
        col('21:35:46', 21), // 1465
        col('22:30:00', 9), // control: no job, no shortened output, no `Collected 9`
    ];
    const chat = chatOf(lines, [SV('20:56:40', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'), SV('20:59:18', 'agenda step shelter_blocks: the scripted job ended: +7 shelter blocks (7 of 14; short)')]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.collect, { match: 0, miss: 1, unverifiable: 2, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.field]), [['22:30:00', 'collect']]);
});

test('#675 (round 17 K): a merged failure `!cmd(args) xN: why` is checked, and needs N failed runs within the hold', () => {
    const sword = (time) => [
        L18(time, "parsed command: { commandName: '!craftRecipe', args: [ 'stone_sword', 1 ] }"),
        L18(time, 'Agent executed: !craftRecipe and got: Action output:'),
        L18(time, 'You do not have the resources to craft stone_sword. To craft stone_sword (at a crafting table): 2 rock: you have none, so get 2 pyrotech:rock (any rock); 1 spartanweaponry:material:0: you have none, so get 1 spartanweaponry:material:0.'),
        L18(time, 'Saved memory to: ./bots/x/memory.json'),
    ];
    const fl = (time, x) => F18(time, 'Recent failures (newest first):', `!craftRecipe("stone_sword", 1)${x}: You do not have the resources to craft stone_sword... (just now at -27, 85, -129, here)`);
    const lines = [REL18, ...sword('21:03:18'), fl('21:03:20', ''), ...sword('21:06:00'), fl('21:06:02', ' x2'), fl('21:06:03', ' x3')];
    const r = memoryFactsCheck(J(lines), []);
    assert.deepEqual(r.byField.failure, { match: 2, miss: 1, unverifiable: 0, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['21:06:03', '!craftRecipe("stone_sword", 1) x3']]);
});

test('soak 18 (I15): a plan asked again within 60 min after the model dropped or deferred that target (or its chain)', () => {
    const cmd = (time, name, args) => [L18(time, `parsed command: { commandName: '${name}', args: [ ${args} ] }`), L18(time, `Agent executed: ${name} and got:`), L18(time, 'Saved memory to: ./bots/x/memory.json')];
    const say = (time, text) => L18(time, `Generated response: ${text}`);
    const lines = [
        REL18,
        ...cmd('21:39:13', '!craftRecipe', "'stone_sword', 1"), // 2162
        ...cmd('21:39:15', '!getCraftingPlan', "'spartanweaponry:material:0', 1"), // 2181
        ...cmd('21:39:18', '!getCraftingPlan', "'pyrotech:tinder', 3"), // 2204
        say('21:39:31', 'Already hold a stone axe and club — that covers the weapon goal, so I\'ll drop the sword hunt. Heading back: !goToCoordinates(-71, 63, -146, 30)'), // 2237
        ...cmd('22:13:50', '!getCraftingPlan', "'stone_sword', 1"), // 2638: counted
        ...cmd('22:13:54', '!getCraftingPlan', "'pyrotech:tinder', 3"), // 2658: counted (the chain)
        say('22:16:51', 'No luck with grass. Leaves sometimes drop tinder — breaking some: !collectBlocks("dynamictrees:leaves0", 8)'), // 3100: no defer
        ...cmd('22:45:00', '!getCraftingPlan', "'spartanweaponry:material:0', 1"), // 66 min after the defer: not counted
        ...cmd('22:46:00', '!getCraftingPlan', "'stone_pickaxe', 1"), // not in the chain
    ];
    const r = repeatedFailures(J(lines)).planAfterDefer;
    assert.deepEqual([r.count, r.defers], [2, 1]);
    assert.deepEqual(r.first.map(x => [x.t, x.target]), [['22:13:50', 'stone_sword'], ['22:13:54', 'pyrotech:tinder']]);
});

test('soak 18 (the committed journal): I13 0 misses (B1-B3), and 6 plans asked again after 4 defers (the sword chain)', () => {
    const E18 = path.join(ROOT, 'test/evidence/g4/g4soak-18-20261127');
    const r = soakInvariants(fs.readFileSync(path.join(E18, 'driver.log'), 'utf8'), { serverText: fs.readFileSync(path.join(E18, 'server.log'), 'utf8') });
    assert.equal(r.I13.misses, 0);
    assert.deepEqual([r.I13.byField.agenda.unverifiable, r.I13.byField.collect.unverifiable], [4, 4]);
    assert.deepEqual([r.I15.planAfterDefer.count, r.I15.planAfterDefer.defers], [6, 4]);
    assert.deepEqual(r.I15.planAfterDefer.first.map(x => x.target), ['stone_sword', 'pyrotech:tinder', 'stone_sword', 'pyrotech:tinder', 'stone_sword', 'pyrotech:tinder']);
    assert.match(render(r, 'g4soak-18-20261127'), /plans asked again after a defer: 6 \(within 60 min of 4 replies that drop or defer the target\)/);
});

test('#677 review 1 (B1): a same-second source unrelated to a stale step does not hide it (the reviewer\'s probe); 244 still unverifiable', () => {
    const lines = [
        REL18,
        F18('20:55:13', 'Agenda: active, step crude_axe (craft a crude axe); done: rocks, sticks, logs'), // 244
        F18('20:58:00', 'Agenda: active, step crude_axe (craft a crude axe); done: rocks, sticks, logs'), // the probe: stale
    ];
    const chat = chatOf(lines, [
        SV('20:55:07', 'agenda step crude_axe started: craft a crude axe'),
        SV('20:55:13', 'agenda step crude_axe done'), SV('20:55:13', 'agenda step first_plank started: make the first plank'),
        SV('20:58:00', 'agenda step food: the scripted job (run 1 of 4 today)'), // unrelated, in the probe's second
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.agenda, { match: 0, miss: 1, unverifiable: 1, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['20:58:00', 'crude_axe']]);
});

test('#677 review 2-5: a shortened output of a non-collecting command hides nothing; a job with no end line ends; xN exact; "for later" no defer', () => {
    const col = (time, n) => F18(time, `Collects: got ${n} pyrotech:rock near -46, 80, -164 (here), just now`);
    const lines = [
        REL18,
        L18('21:00:00', 'Agent executed: !nearbyBlocks and got: Action output is very long (2000 chars) and has been shortened.'),
        col('21:00:10', 5), // review 2: a miss, not hidden by !nearbyBlocks
        col('21:20:00', 6), // review 3: the job at 21:05 had no end line: closed by 21:15, so a miss
        col('21:05:30', 7), // ... while it ran: unverifiable
    ];
    const chat = chatOf(lines, [SV('21:05:00', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)')]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.collect, { match: 0, miss: 2, unverifiable: 1, trivial: 0 });
    // review 4: xN = exactly N runs with the full args, each within 5 min of the next.
    const run = (time, args) => [
        L18(time, `parsed command: { commandName: '!collectBlocks', args: [ ${args} ] }`),
        L18(time, 'Agent executed: !collectBlocks and got: Action output:'), L18(time, 'Collected 0 pyrotech:rock.'), L18(time, 'Saved memory to: ./bots/x/memory.json'),
    ];
    const fl = (time, args, x) => F18(time, 'Recent failures (newest first):', `!collectBlocks(${args})${x}: Collected 0 pyrotech:rock. (just now at 0, 64, 0, here)`);
    const k = [
        REL18, ...run('22:00:00', "'pyrotech:rock', 6"), ...run('22:07:00', "'pyrotech:rock', 6"), ...run('22:09:00', "'pyrotech:rock', 6"),
        fl('22:09:01', '"pyrotech:rock", 6', ' x2'), // 22:07 and 22:09; 22:00 is 7 min before 22:07: exactly 2
        fl('22:09:02', '"pyrotech:rock", 6', ' x3'), // a miss: the gap 22:00-22:07 is over the hold
        ...run('22:10:00', "'pyrotech:rock', 2"),
        fl('22:10:01', '"pyrotech:rock", 2', ' x2'), // a miss: one run with these full args (the first arg alone is not the key)
    ];
    const rk = memoryFactsCheck(J(k), []);
    assert.deepEqual(rk.byField.failure, { match: 1, miss: 2, unverifiable: 0, trivial: 0 });
    // review 5: soak 8's "I'll keep it for later" is no defer.
    const d = [
        REL18, L18('10:00:00', "parsed command: { commandName: '!getCraftingPlan', args: [ 'stone_sword', 1 ] }"), L18('10:00:00', 'Agent executed: !getCraftingPlan and got:'),
        L18('10:01:00', 'Generated response: A sword plan is long. I\'ll keep the sword idea for later: !forage'),
        L18('10:02:00', "parsed command: { commandName: '!getCraftingPlan', args: [ 'stone_sword', 1 ] }"), L18('10:02:00', 'Agent executed: !getCraftingPlan and got:'),
    ];
    assert.deepEqual([repeatedFailures(J(d)).planAfterDefer.count, repeatedFailures(J(d)).planAfterDefer.defers], [0, 0]);
});

test('S18a (#680): "Your decisions: …" after the failures ends the failure lines; I13 does not judge it', () => {
    const parts = [
        'Recent failures (newest first):',
        '!collectBlocks("pyrotech:tinder", 3): Collected 0 pyrotech:tinder. (just now at -21, 89, -140, here)',
        "Your decisions: 'a stone sword can wait until tinder shows up' (just now); 'I'll drop the sword hunt' (34 min ago)",
        'Deaths: 0 since this memory began',
    ];
    const f = factsFields(`Facts from the game (computed now, not remembered): / ${parts.join(' / ')}`);
    assert.deepEqual(f.failures, [parts[1]]);
    assert.equal(f.decisions, parts[2]);
    assert.equal(f.deaths, parts[3]);
    const lines = [
        REL, L('10:00:00', "parsed command: { commandName: '!collectBlocks', args: [ 'pyrotech:tinder', 3 ] }"),
        L('10:00:00', 'Agent executed: !collectBlocks and got: Action output:'), L('10:00:00', 'Collected 0 pyrotech:tinder.'), L('10:00:00', 'Saved memory to: ./bots/x/memory.json'),
        facts('10:00:05', ...parts),
    ];
    const r = memoryFactsCheck(J(lines), []);
    assert.deepEqual(r.byField.failure, { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
});

// Soak 19 (2026-11-28, #690): the two I13 checker artefacts. The lines are soak 19's (driver.log line numbers in the
// comments), with fewer fields.
const D19 = '2026-11-28';
const L19 = (time, msg) => L(time, msg, D19);
const F19 = (time, ...parts) => L19(time, `[memory] facts 999 chars: Facts from the game (computed now, not remembered): / ${parts.join(' / ')}`);
const REL19 = L19('13:53:15', '[release] rotn-v0.1.25-4c775d3da274');

test('soak 19 (#690 miss 1): an !agenda reply naming another step than the driver\'s last "started" one, the facts\' step, is unverifiable; a stale step still a miss', () => {
    const done = 'rocks, sticks, crude_axe, logs, first_plank, crafting_tools, crafting_table, planks_sticks, stone_pickaxe, stone_axe';
    const lines = [
        REL19,
        L19('14:01:17', `Agent executed: !agenda and got: agenda: active, step shelter_blocks (keep 14 blocks for the night's shelter and its repairs); done: ${done}`), // 640
        F19('14:01:28', `Agenda: active, step cobblestone (make cobblestone from rocks); done: ${done}`), // 667: the driver's step
        F19('14:01:28', 'Agenda: active, step planks_sticks (make planks and sticks at the table); done: rocks, sticks'), // control: neither source's step
    ];
    const chat = chatOf(lines, [
        SV('14:01:06', 'agenda step shelter_blocks: the scripted job ended: +6 shelter blocks (6 of 14; the collect\'s time limit)'), // server.log:415
        SV('14:01:07', 'agenda step stone_axe started: craft a stone axe'), SV('14:01:14', 'agenda step stone_axe done'),
        SV('14:01:14', 'agenda step cobblestone started: make cobblestone from rocks'), // :420
        SV('14:01:29', 'agenda step cobblestone done'), SV('14:01:29', 'agenda done'), // :424, :425
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.agenda, { match: 0, miss: 1, unverifiable: 1, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['14:01:28', 'planks_sticks']]);
});

test('#694 review 1: after the agenda finished (a `done` reply, the standing goal started, an `agenda done`), a stale facts step stays a miss', () => {
    const lines = [
        REL19,
        L19('14:01:25', 'Agent executed: !agenda and got: agenda: done (all steps); the standing goal runs'), // the reviewer's repro
        F19('14:01:40', 'Agenda: active, step cobblestone (make cobblestone from rocks); done: rocks, sticks'),
        L19('14:05:10', 'Agent executed: !agenda and got: agenda: active, step shelter_blocks (keep 14 blocks for the night\'s shelter and its repairs); done: rocks'),
        F19('14:05:20', 'Agenda: active, step cobblestone (make cobblestone from rocks); done: rocks, sticks'), // a reply names another step, but the agenda finished since cobblestone started
    ];
    const chat = chatOf(lines, [
        SV('14:01:14', 'agenda step cobblestone started: make cobblestone from rocks'),
        SV('14:01:20', 'agenda standing goal started (day 0)'),
        SV('14:05:00', 'agenda step cobblestone done'), SV('14:05:00', 'agenda done'),
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.agenda, { match: 0, miss: 2, unverifiable: 0, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => m.t), ['14:01:40', '14:05:20']);
});

test('soak 19 (#690 misses 2-5): the rock route\'s "Crafted N cobble from your rocks[ (instead of X)], of M asked." is a collect\'s source', () => {
    const col = (time, n, item) => F19(time, `Collects: got ${n} ${item} near -150, 62, 22 (12 NW), just now`);
    const lines = [
        REL19,
        L19('14:02:59', 'Crafted 3 cobble from your rocks (instead of undergroundbiomes:metamorphic_stone), of 4 asked.'), // 797
        col('14:03:05', 3, 'undergroundbiomes:metamorphic_stone'),
        L19('14:34:25', 'Collected 18 pyrotech:rock (7 pyrotech_compat:rock_sedimentary:0, 9 pyrotech_compat:rock_metamorphic:6, 2 pyrotech_compat:rock_igneous:7).'), // 1526
        L19('14:34:25', 'Crafted 3 cobble from your rocks, of 10 asked.'), // 1527
        col('14:34:40', 3, 'cobblestone'), // 1550
        col('14:34:41', 18, 'pyrotech:rock'),
        col('14:34:42', 4, 'cobblestone'), // control: another count, no source
        L19('14:35:13', 'Crafted 2 of 3 cobble from the rocks you carry: the craft stopped (see above), so no more rocks are collected for it.'), // 1687: not this line
        col('14:35:14', 2, 'cobblestone'), // control: a stopped craft is not a collect's end line
    ];
    const r = memoryFactsCheck(J(lines), []);
    assert.deepEqual(r.byField.collect, { match: 3, miss: 2, unverifiable: 0, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['14:34:42', '4 cobblestone'], ['14:35:14', '2 cobblestone']]);
});

test('soak 19 (the committed journal): I13 0 misses (the !agenda reply, the rock route\'s end line)', () => {
    const E19 = path.join(ROOT, 'test/evidence/g4/g4soak-19-20261128');
    const r = soakInvariants(fs.readFileSync(path.join(E19, 'driver.log'), 'utf8'), { serverText: fs.readFileSync(path.join(E19, 'server.log'), 'utf8') });
    assert.equal(r.I13.misses, 0);
    assert.deepEqual([r.I13.byField.agenda.unverifiable, r.I13.byField.collect.miss, r.I13.byField.collect.match], [4, 0, 135]);
});

const D20 = '2026-11-29';
const L20 = (time, msg) => L(time, msg, D20);
const F20 = (time, ...parts) => L20(time, `[memory] facts 999 chars: Facts from the game (computed now, not remembered): / ${parts.join(' / ')}`);
const REL20 = L20('00:30:32', '[release] rotn-v0.1.26-665a00fe32f7');

test('soak 20 (#701): a command\'s failure follows its [result] line (ok=false, not interrupted), else the output\'s words', () => {
    const run = (time, args, result, ...out) => [
        L20(time, `parsed command: { commandName: '!craftRecipe', args: [ ${args} ] }`),
        ...(result ? [L20(time, `[result] cmd=!craftRecipe args=${JSON.stringify(JSON.parse(`[${args.replace(/'/g, '"')}]`))} ${result} where=- why=""`)] : []),
        L20(time, `Agent executed: !craftRecipe and got: ${out[0]}`), ...out.slice(1).map(o => L20(time, o)),
        L20(time, 'Saved memory to: ./bots/x/memory.json'),
    ];
    const lines = [
        REL20,
        ...run('00:38:09', "'cobblestone', 1", 'ok=false code=missing', 'Action output:', 'Cobblestone takes 4 rocks of one kind, and each kind makes its own cobblestone; you have 1 pyrotech_compat:rock_igneous:0. Collect more with !collectBlocks("pyrotech:rock", 8).'), // soak 20 973: no failure word
        ...run('00:39:53', "'cobblestone', 1", 'ok=true code=ok', 'Action output:', 'Could not find a table nearby, so one was placed.'), // ok=true wins over the words
        ...run('00:40:00', "'cobblestone', 1", 'ok=false code=interrupted', 'Action output:', 'Cobblestone takes 4 rocks of one kind.'), // the agent records no failure for an interrupt
        ...run('00:40:07', "'stone_axe', 1", null, 'Action output:', 'You do not have the resources to craft stone_axe.'), // no [result] line: the words decide
        ...run('00:40:10', "'stone_axe', 1", null, 'Action output:', 'Crafted it.'),
    ];
    assert.deepEqual(executedCommands(J(lines)).map(c => [c.args, c.failed]), [
        ["'cobblestone', 1", true], ["'cobblestone', 1", false], ["'cobblestone', 1", false], ["'stone_axe', 1", true], ["'stone_axe', 1", false]]);
    // A [result] line for another command (a scripted job's) does not decide this one's.
    const other = [REL20, L20('00:41:00', "parsed command: { commandName: '!collectBlocks', args: [ 'log', 2 ] }"), L20('00:41:01', '[result] cmd=!craftRecipe args=["stick",1] ok=false code=missing where=- why="x"'),
        L20('00:41:02', 'Agent executed: !collectBlocks and got: Action output:'), L20('00:41:02', 'Collected 2 log.')];
    assert.deepEqual(executedCommands(J(other)).map(c => c.failed), [false]);
    // The facts' failure line for the 00:38:09 refusal is then a match (soak 20: 67 such misses before).
    const fl = F20('00:38:10', 'Recent failures (newest first):', '!craftRecipe("cobblestone", 1): Cobblestone takes 4 rocks of one kind, and each kind ... (just now at 36, 85, -77, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines.slice(0, 9), fl]), []).byField.failure, { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
});

test('soak 20 (#701): after agenda done, the standing goal\'s "step X started" is a source for X; a plain done against it is unverifiable; its scripted job is no step', () => {
    const lines = [
        REL20,
        F20('01:54:12', 'Agenda: done (before night it still keeps the shelter blocks), step weapon (hold a weapon for the night); done: rocks, sticks'), // 2958
        F20('01:57:37', 'Agenda: done (before night it still keeps the shelter blocks), all steps done; done: rocks, sticks'), // 3377
        F20('01:57:44', 'Agenda: active, step shelter_blocks (keep 14 blocks for the night\'s shelter and its repairs); done: rocks'), // control: the agenda is done
    ];
    const chat = chatOf(lines, [
        SV('00:39:47', 'agenda step cobblestone done'), SV('00:39:47', 'agenda done'),
        SV('01:51:07', 'agenda standing goal started (day 2)'),
        SV('01:53:15', 'agenda step weapon started: hold a weapon for the night'),
        SV('01:57:38', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'),
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    // 01:54:12 `done (…), step weapon` matches the standing step; 01:57:37 a plain `done` against it is unverifiable
    // (#705 review 1); 01:57:44 `active, step shelter_blocks` stays a miss (the scripted job is no step).
    assert.deepEqual(r.byField.agenda, { match: 1, miss: 1, unverifiable: 1, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['01:57:44', 'shelter_blocks']]);
});

test('#705 review 2: `Agenda: active, step X` against the open standing-goal step X is a miss (the agenda is done); `done (…), step X` still matches', () => {
    const lines = [
        REL20,
        F20('01:54:12', 'Agenda: done (before night it still keeps the shelter blocks), step weapon (hold a weapon for the night); done: rocks, sticks'),
        F20('01:54:30', 'Agenda: active, step weapon (hold a weapon for the night); done: rocks, sticks'),
        F20('01:55:00', 'Agenda: active, step food (have food for the night); done: rocks'), // control: another step, a miss as before
    ];
    const chat = chatOf(lines, [
        SV('00:39:47', 'agenda step cobblestone done'), SV('00:39:47', 'agenda done'),
        SV('01:51:07', 'agenda standing goal started (day 2)'),
        SV('01:53:15', 'agenda step weapon started: hold a weapon for the night'),
    ]);
    const r = memoryFactsCheck(J(lines), chat);
    assert.deepEqual(r.byField.agenda, { match: 1, miss: 2, unverifiable: 0, trivial: 0 });
    assert.deepEqual(r.missesFirst.map(m => [m.t, m.said]), [['01:54:30', 'weapon'], ['01:55:00', 'food']]);
    // control: before the agenda finished, `active, step weapon` after `step weapon started` matches
    const early = [REL20, F20('00:30:30', 'Agenda: active, step weapon (hold a weapon for the night); done: rocks, sticks')];
    const r2 = memoryFactsCheck(J(early), chatOf(early, [SV('00:30:00', 'agenda step weapon started: hold a weapon for the night')]));
    assert.deepEqual(r2.byField.agenda, { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
});

test('#707 review 1 (b, c): after agenda done, a standing step is no ground for the reply-disagrees or the same-second rule', () => {
    const base = [SV('00:39:47', 'agenda step cobblestone done'), SV('00:39:47', 'agenda done'), SV('01:51:07', 'agenda standing goal started (day 2)'),
        SV('01:53:15', 'agenda step weapon started: hold a weapon for the night')];
    // (b) a later !agenda reply names food; the facts still say `active, step weapon`: a miss, not unverifiable
    const b = [REL20, L20('01:54:00', 'Agent executed: !agenda and got: agenda: active, step food (have food for the night); done: rocks, sticks'),
        F20('01:54:10', 'Agenda: active, step weapon (hold a weapon for the night); done: rocks, sticks')];
    const rb = memoryFactsCheck(J(b), chatOf(b, base));
    assert.deepEqual(rb.byField.agenda, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
    // (c) the standing weapon start in an earlier second, another step's start in the facts' own second: a miss
    const c = [REL20, F20('01:54:10', 'Agenda: active, step weapon (hold a weapon for the night); done: rocks, sticks')];
    const rc = memoryFactsCheck(J(c), chatOf(c, [...base, SV('01:54:10', 'agenda step food started: have food for the night')]));
    assert.deepEqual(rc.byField.agenda, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
});

test('soak 20 (#701): a later job\'s count before it takes off the cobble crafts between the facts line and the job\'s start; other changes there make it no evidence', () => {
    const craft = (time, item, have) => [L20(time, `Cobblestone from your rocks: 1 ${item} (4 pyrotech_compat:rock_igneous:7 each).`),
        L20(time, `Successfully crafted ${item} from your pyrotech_compat:rock_igneous:7 rocks, you now have ${have} ${item}.`)];
    const sb = (time, n) => F20(time, `Reserves: shelter blocks ${n} of 14 (stone or cobble; ${14 - n} short; counted now, new crafts included), dirt 59; food held 18.9 points, a night needs 0 more than your bar`);
    const lines = [REL20, sb('01:13:54', 12), ...craft('01:14:00', 'undergroundbiomes:igneous_cobble:7', 1), sb('01:14:03', 13)]; // soak 20 2350, 2364
    const job = [SV('01:14:20', 'agenda step shelter_blocks: the scripted job (run 1 of 2 today)'), SV('01:14:21', 'agenda step shelter_blocks: the scripted job ended: +0 shelter blocks (13 of 14; stopped); stopped early: not counted')];
    const r = memoryFactsCheck(J(lines), chatOf(lines, job));
    assert.deepEqual(r.byField['shelter blocks'], { match: 2, miss: 0, unverifiable: 0, trivial: 0 });
    // A craft of unknown gain between: that job's count before it is no evidence (unverifiable, not a miss).
    const unknown = [REL20, sb('01:13:54', 12), L20('01:14:00', "parsed command: { commandName: '!craftRecipe', args: [ 'cobblestone', 1 ] }"),
        L20('01:14:00', 'Agent executed: !craftRecipe and got: Action output is very long (517 chars) and has been shortened.')];
    assert.deepEqual(memoryFactsCheck(J(unknown), chatOf(unknown, job)).byField['shelter blocks'], { match: 0, miss: 0, unverifiable: 1, trivial: 0 });
    // #705 review 3: a cobble collect, a placement or a shelter line in the span: that count is no evidence either.
    for (const x of ['Collected 2 undergroundbiomes:metamorphic_cobble:6.', 'Crafted 2 cobble from your rocks, of 4 asked.', 'Placed undergroundbiomes:igneous_cobble:7 at -78, 63, -94.', '[shelter] pickaxe check: need level 0; inventory: stone_pickaxe; off hand: empty; cursor: empty; held: nothing']) {
        const with_ = [REL20, sb('01:13:54', 12), ...craft('01:14:00', 'undergroundbiomes:igneous_cobble:7', 1), L20('01:14:05', x)];
        assert.deepEqual(memoryFactsCheck(J(with_), chatOf(with_, job)).byField['shelter blocks'], { match: 0, miss: 0, unverifiable: 1, trivial: 0 }, x);
    }
    // A collect of 0 (soak 17 18:39:27, `Collected 0 cobblestone.`) changes nothing: still a match.
    const zero = [REL20, sb('01:13:54', 12), ...craft('01:14:00', 'undergroundbiomes:igneous_cobble:7', 1), L20('01:14:05', 'Collected 0 cobblestone.')];
    assert.deepEqual(memoryFactsCheck(J(zero), chatOf(zero, job)).byField['shelter blocks'], { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
});

test('soak 20 (the committed journal): I13 failure 0, agenda 0, shelter blocks only the 5 post-respawn dirt-count misses', () => {
    const E20 = path.join(ROOT, 'test/evidence/g4/g4soak-20-20261128');
    const r = soakInvariants(fs.readFileSync(path.join(E20, 'driver.log'), 'utf8'), { serverText: fs.readFileSync(path.join(E20, 'server.log'), 'utf8') });
    assert.equal(r.I13.misses, 5);
    assert.deepEqual([r.I13.byField.failure.miss, r.I13.byField.agenda.miss, r.I13.byField['shelter blocks'].miss], [0, 0, 5]);
    assert.deepEqual(r.I13.missesFirst.map(m => [m.line, m.said]), [[2783, 0], [2804, 0], [2873, 0], [2979, 0], [2995, 0]]);
});

test('#705 review 2 (soak 20 2236-2249): an ok=false command whose output shows a change is a change for I14; one with none is not', () => {
    const craft = (time, result, out) => [
        L20(time, "parsed command: { commandName: '!craftRecipe', args: [ 'cobblestone', 4 ] }"),
        L20(time, `[result] cmd=!craftRecipe args=["cobblestone",4] ${result} where=- why="Cobblestone takes 4 rocks of one kind"`),
        L20(time, 'Agent executed: !craftRecipe and got: Action output:'), L20(time, out),
        L20(time, 'Saved memory to: ./bots/x/memory.json'),
    ];
    const reply = (time) => L20(time, 'Generated response: I have 13 cobble now. !inventory');
    const listing = (time, n) => [L20(time, 'INVENTORY'), L20(time, `- undergroundbiomes:metamorphic_cobble:6: ${n}`)];
    // The failed craft made 2 cobble first (soak 20: `Successfully crafted …`, then ok=false code=missing): the listing
    // after it is no evidence for a reply before it.
    const changed = [REL20, reply('01:13:19'), ...craft('01:13:20', 'ok=false code=missing', 'Successfully crafted 2 undergroundbiomes:metamorphic_cobble:6 from your rocks.'), ...listing('01:13:27', 13)];
    assert.deepEqual(executedCommands(J(changed)).map(c => [c.failed, c.changed]), [[true, true]]);
    assert.deepEqual(wrongClaims(J(changed), []).byKind.count, [0, 0, 1]);
    // Control: a refusal that changed nothing leaves the listing after it as evidence (a right claim).
    const none = [REL20, reply('01:13:19'), ...craft('01:13:20', 'ok=false code=missing', 'Cobblestone takes 4 rocks of one kind, and each kind makes its own cobblestone.'), ...listing('01:13:27', 13)];
    assert.deepEqual(executedCommands(J(none)).map(c => [c.failed, c.changed]), [[true, false]]);
    assert.deepEqual(wrongClaims(J(none), []).byKind.count, [1, 0, 0]);
    // #705 review 4: a [result] line with other args (another craft's) does not decide this one.
    const otherArgs = [REL20, L20('01:13:19', "parsed command: { commandName: '!craftRecipe', args: [ 'cobblestone', 4 ] }"),
        L20('01:13:19', '[result] cmd=!craftRecipe args=["cobblestone",1] ok=false code=missing where=- why="x ok=true code=ok"'),
        L20('01:13:20', 'Agent executed: !craftRecipe and got: Action output:'), L20('01:13:20', 'Successfully crafted 1 cobble.')];
    assert.deepEqual(executedCommands(J(otherArgs)).map(c => c.failed), [false]);
});

const D21 = '2026-11-30';
const L21 = (time, msg) => L(time, msg, time < '12:00' ? '2026-12-01' : D21); // the soak ran past midnight
const F21 = (time, ...parts) => L21(time, `[memory] facts 999 chars: Facts from the game (computed now, not remembered): / ${parts.join(' / ')}`);
const REL21 = L21('23:15:40', '[release] rotn-v0.1.27-d712ea503270');
// One command run: its parsed line, its `[result]` line when `code` is given (results.js resultLine), its output.
const run21 = (time, cmd, args, code, out) => [
    L21(time, `parsed command: { commandName: '${cmd}', args: [ ${args} ] }`),
    ...(code ? [L21(time, `[result] cmd=${cmd} args=${JSON.stringify(args ? JSON.parse(`[${args.replace(/'/g, '"')}]`) : [])} ok=false code=${code} where=- why=${JSON.stringify(out)}`)] : []),
    L21(time, `Agent executed: ${cmd} and got: Action output:`), L21(time, out),
    L21(time, 'Saved memory to: ./bots/x/memory.json'),
];

test('soak 21 (#712 note 1): the xN chain keys on the command and its [result] code, as recordFailure does', () => {
    const ripe = 'No ripe wild food within 24 blocks (wildberry bushes with berries, ripe herbs, HarvestCraft gardens).';
    const here = (s) => `Not foraging: you foraged within 24 blocks of here ${s} s ago and found nothing ripe; it does not grow back that fast. Go 24 or more blocks away first, or hunt (!searchForEntity).`;
    const lines = [
        REL21,
        ...run21('23:59:20', '!forage', '', 'nothing-ripe', ripe), // soak 21 2051
        ...run21('23:59:28', '!forage', '', 'foraged-here', here(9)), // 2084
        ...run21('23:59:37', '!forage', '', 'foraged-here', here(18)), // 2118
    ];
    // soak 21 2127 (23:59:40): `x2` is the two foraged-here refusals, the plain entry the nothing-ripe one: both match
    // (the checker counted 3 failed !forage runs before, and marked `x2` a miss)
    const facts = (time, ...entries) => F21(time, 'Recent failures (newest first):', ...entries);
    const x2 = facts('23:59:40', '!forage x2: Not foraging: you foraged within 24 blocks of here 18 s ago and found no... (just now at -84, 68, -13, here)',
        '!forage: No ripe wild food within 24 blocks (wildberry bushes with berries, ripe her... (just now at -83, 69, -13, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, x2]), []).byField.failure, { match: 2, miss: 0, unverifiable: 0, trivial: 0 });
    // controls: `x3` of the foraged-here refusals, and `x2` of the single nothing-ripe one, are misses
    const x3 = facts('23:59:40', '!forage x3: Not foraging: you foraged within 24 blocks of here 18 s ago and found no... (just now at -84, 68, -13, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, x3]), []).byField.failure, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
    const ripe2 = facts('23:59:40', '!forage x2: No ripe wild food within 24 blocks (wildberry bushes with berries, ripe her... (just now at -83, 69, -13, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, ripe2]), []).byField.failure, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
    // a later nothing-ripe within 5 min of the first chains with it across the foraged-here ones (soak 21 00:00:13: x2)
    const later = [...lines, ...run21('00:00:13', '!forage', '', 'nothing-ripe', ripe),
        facts('00:00:14', '!forage x2: No ripe wild food within 24 blocks (wildberry bushes with berries, ripe her... (just now at -83, 69, -13, here)')];
    assert.deepEqual(memoryFactsCheck(J(later), []).byField.failure, { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
});

test('soak 21 (#712 note 1): with no [result] line the xN chain keys on the why (the output\'s last line)', () => {
    const lines = [
        REL21,
        ...run21('00:00:15', '!searchForEntity', "'pig', 64", null, 'Could not find any pig in 64 blocks.'),
        ...run21('00:00:30', '!searchForEntity', "'pig', 64", null, 'Could not find any pig in 64 blocks. Animals in sight: animania:toad.'),
        ...run21('00:00:45', '!searchForEntity', "'pig', 64", null, 'Could not find any pig in 64 blocks.'),
    ];
    const facts = (...entries) => F21('00:00:46', 'Recent failures (newest first):', ...entries);
    // the two runs with the same why are x2, the other one its own entry: both match (all three chained before: a miss)
    const ok = facts('!searchForEntity("pig", 64) x2: Could not find any pig in 64 blocks. (just now at 1, 64, 1, here)',
        '!searchForEntity("pig", 64): Could not find any pig in 64 blocks. Animals in sight: animania:toad. (just now at 1, 64, 1, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, ok]), []).byField.failure, { match: 2, miss: 0, unverifiable: 0, trivial: 0 });
    const x3 = facts('!searchForEntity("pig", 64) x3: Could not find any pig in 64 blocks. (just now at 1, 64, 1, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, x3]), []).byField.failure, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
});

test('soak 21 (#712 note 1, #715 review 3): executedCommands gives each run its code and the memory\'s why', () => {
    const lines = [
        REL21,
        ...run21('23:59:20', '!forage', '', 'nothing-ripe', 'No ripe wild food within 24 blocks.'),
        ...run21('23:59:28', '!forage', '', 'foraged-here', 'Not foraging: you foraged within 24 blocks of here 9 s ago.'),
        ...run21('00:00:15', '!searchForEntity', "'pig', 64", null, 'Could not find any pig in 64 blocks.'),
        ...run21('00:00:20', '!craftRecipe', "'stick', 1", 'failed', 'Could not craft stick.'), // results.js: ok=false with no code
    ];
    assert.deepEqual(executedCommands(J(lines)).map(c => [c.code, c.failed, c.why]), [
        ['nothing-ripe', true, 'No ripe wild food within 24 blocks.'], ['foraged-here', true, 'Not foraging: you foraged within 24 blocks of here 9 s ago.'],
        [null, true, 'Could not find any pig in 64 blocks.'], [null, true, 'Could not craft stick.']]);
});

test('#715 review 1: a logged code=failed is no code, so the xN chain keys on the why, as recordFailure does', () => {
    const lines = [
        REL21,
        ...run21('00:10:00', '!craftRecipe', "'stick', 1", 'failed', 'Could not craft stick: no planks.'),
        ...run21('00:10:20', '!craftRecipe', "'stick', 1", 'failed', 'Could not craft stick: the table is gone.'),
        ...run21('00:10:40', '!craftRecipe', "'stick', 1", 'failed', 'Could not craft stick: no planks.'),
    ];
    const facts = (...entries) => F21('00:10:41', 'Recent failures (newest first):', ...entries);
    // two entries by why (keyed on code:failed, all three chained before: x2 a miss)
    const ok = facts('!craftRecipe("stick", 1) x2: Could not craft stick: no planks. (just now at 1, 64, 1, here)',
        '!craftRecipe("stick", 1): Could not craft stick: the table is gone. (just now at 1, 64, 1, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, ok]), []).byField.failure, { match: 2, miss: 0, unverifiable: 0, trivial: 0 });
    const x3 = facts('!craftRecipe("stick", 1) x3: Could not craft stick: no planks. (just now at 1, 64, 1, here)');
    assert.deepEqual(memoryFactsCheck(J([...lines, x3]), []).byField.failure, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
});

test('#715 review 2: the hold is strictly under 5 min (the memory\'s `when - e.at < failureHoldMs`): runs 5:00 apart are two entries', () => {
    const ripe = 'No ripe wild food within 24 blocks.';
    const pair = (second) => [REL21, ...run21('00:20:00', '!forage', '', 'nothing-ripe', ripe), ...run21(second, '!forage', '', 'nothing-ripe', ripe)];
    const facts = (time, entry) => F21(time, 'Recent failures (newest first):', entry);
    const x2 = (time) => facts(time, `!forage x2: ${ripe} (just now at 1, 64, 1, here)`);
    const one = (time) => facts(time, `!forage: ${ripe} (just now at 1, 64, 1, here)`);
    // exactly 5:00 apart: a new entry, so `x2` is a miss and the plain entry a match
    assert.deepEqual(memoryFactsCheck(J([...pair('00:25:00'), x2('00:25:01')]), []).byField.failure, { match: 0, miss: 1, unverifiable: 0, trivial: 0 });
    assert.deepEqual(memoryFactsCheck(J([...pair('00:25:00'), one('00:25:01')]), []).byField.failure, { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
    // 4:59 apart: one entry, `x2`
    assert.deepEqual(memoryFactsCheck(J([...pair('00:24:59'), x2('00:25:00')]), []).byField.failure, { match: 1, miss: 0, unverifiable: 0, trivial: 0 });
});

test('soak 21 (the committed journal): I13 0 misses; the 45 !forage xN entries match', () => {
    const E21 = path.join(ROOT, 'test/evidence/g4/g4soak-21-20261130');
    const r = soakInvariants(fs.readFileSync(path.join(E21, 'driver.log'), 'utf8'), { serverText: fs.readFileSync(path.join(E21, 'server.log'), 'utf8') });
    assert.equal(r.I13.misses, 0);
    assert.deepEqual(r.I13.byField.failure, { match: 302, miss: 0, unverifiable: 0, trivial: 0 });
});
