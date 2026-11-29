# G4 soak 20: `g4-soak-2h` on the CX23 service (2026-11-29)

**Label: the twentieth soak, run under the lead's written GO `G4-SOAK-20-20261128`. It is never G4 acceptance evidence.**
- **SMOKE-PASS, 10 of 10 checks**, with the ADR 0010 targets (850 MiB, USD 0.05/h). `result.json` marks the run not-gate (`gateValid: false`), for three reasons: the S-run reason from #436, and the step-7 runner's (a) no `ROTN_G4_ACCEPT` marker and (d) no gate/ctl hash confirmation.
- **The first soak on rotn-v0.1.26.** This release adds skills-rotn's three soak 19 fixes:
  - A (#693): the shelter fight backs off from a mob it cannot see, and the fight gives way to the repair first;
  - B (#696): a craft whose result would be thrown on the ground is not made;
  - C (#697): after a by-hand break the collect waits for the drop and says what became of it (`[collect] the drop of …`).

  The run went from 00:30:31 to 02:30:54 UTC, on one test server.
- **One death** (01:47:34, `driver.log:2711`), in the night-2 shelter: a zombie dug at the wall, and the bot burrowed one step to -109, 63, -36 and sealed the cell behind it (-109, 63/64, -37). 5 s later the night routine took the zombie at -109, 63, -38, 2.0 m away and most likely beyond an open seal cell at -37 (the journal does not name the open cell), as "in reach" and backed away into -109, 63, -35, where two zombies reached it and took its 20 health in 4 s. `deaths_reported` passes. After the respawn the night routine could not build a shelter at the spawn: **every block it placed there did not stay**. The bot held a 24-dirt stack that no line accounts for; whether the server's hand held it is not in the logs. The leading hypothesis is an inventory or held-slot desync after the respawn (owners' note 5). Morning came 3 min later. The respawn walk then took the bot 68 blocks away, and by 01:55:25 it had a stone axe and a stone pickaxe again. See (a) and (e).
- **`no_trap` PASS** in the run and in all six live checks. **I1 is 1**: a 1.8-min path-failure episode that the escape cleared in 21 s (02:03:41-02:04:02), after a destructive `!goToCoordinates` walk. No trap span.
- **`ate_when_low`: 7 `low` lines, 7 fed**, each 1-2 s later; none "not decided". The lowest food line is 8.
- **The full-inventory guard (watch item (c)):** one craft refused with `code=no-room` (01:14:02, `2379`), and **0 craft results thrown on the ground** (no `[forge-bridge] craft result … thrown on the ground` line). The model then tried to free a slot and **`!discard` could not name a Dynamic Trees seed**: upstream Mindcraft's argument parser adds an `s` to any item name that ends in `seed` (owners' note 1).
- **The new `[collect] the drop of …` lines (watch item (d)): 197**; 182 picked up, 14 still on the ground, 1 gave another item. The pickup waits added 157 s in all. Only 2 `[collect] no … yet` lines remain (soak 19: 64).
- **The memory checks (watch item (f)):**
  - **I13:** the checker reports 77 misses in 1,238 fields. **By hand, all 77 are checker artefacts; 0 wrong facts.** 67 come from one cause: the checker reads a failure from the output text, and the rock-route cobble refusal (`Cobblestone takes 4 rocks of one kind, …`) has no failure word in it, while the memory uses the `[result] ok=false` line.
  - **I14:** of the **12 replies that give a shelter-block count, 1 is wrong** (`2483`, 15 for 14; soak 19: 3).
  - **I15:** 1 repeat. **Summaries: 0 calls. `Your decisions:` lines: 0.**
- **The agenda was done in 9.1 min** (soak 19: 8.1).
- **Cost: USD 0.017311/h** (the gate's), from 142 calls, all to Wafer. **By day 0.0480/h, by night 0/h.** Soak 19: 0.012579/h, by day 0.0347/h.
- **Rejected clicks: 0. `[tool] … broke`: 0. `!getCraftingPlan`: 0 calls. No stone-sword loop.**

Every address is redacted (`<ip>`): the CX23's, the dev server's and the test server's.

## Set-up
| | |
| --- | --- |
| Harness | Tag `rotn-v0.1.26`, which is develop `665a00fe`, in a fresh detached checkout. **`npm ci` was not run** (it can be OOM-killed on the CX33). `node_modules` was copied from an installed agent worktree, after `cmp` and `diff -r` showed that `package.json`, `package-lock.json` and `patches/` match the tag byte for byte. Its installed mineflayer has #691's patch (`cursorTossed`). `patch-package --error-on-fail` then reported all 9 patches applied, and `run.mjs --list` ran. Command: `run.mjs --scenario g4-soak-2h --service frcfld`, started once and not retried |
| GO marker | `ROTN_SERVICE_GO=G4-SOAK-20-20261128:frcfld:test-server-host-confirmed`. In `result.json`, `service.goId` is `G4-SOAK-20-20261128`, with no start error |
| The bot | The CX23 unit `mindcraft-rotn@frcfld`, on release `rotn-v0.1.26`, which the lead deployed through the gate. Before the run the unit was inactive and disabled, and the lead had reset its Mindcraft state (archive `frcfld-20261128T232320Z`). The human set the env `host` to the soak server and confirmed it, with the file `root:root 600`. After the unit's systemd start (00:30:31, `driver.log:1`), the journal shows: `[settings] effective allow_insecure_coding=false` (`3`); `task_givers=["JQDAW"] allow_server_task_giver=false` (`4`); `[release] rotn-v0.1.26-665a00fe32f7` (`5`, the harness's commit); `[state] <bot> at start: tasks=absent agenda=absent memory=absent` (`14`); and `[forge-bridge] bettercombat attack: on` (`34`). There were three `Error with embedding model, using word-overlap instead.` lines at 00:30:38 |
| Test server | `up` failed twice at 23:25 UTC on 2026-11-28, before creating anything: `hcloud: Primary IP limit exceeded (resource_limit_exceeded)`, with the project holding 0 servers and 0 Primary IPs. Each time the script's teardown verified nothing was left. The human fixed the account's limit (the lead's NEEDS-HUMAN #699), and the third `up` made `mcr-test-20261129-002612`, a CPX42 in nbg1: created 00:26:24, ready 00:28:55, with the watchdog `delete-after` at 2026-11-29T04:26:18Z (TTL 4 h). Mod Director: 1 pinned download and 337 jars of the pinned zip match, 0 extra mods. Deleted at 02:36:40: ran 130 min, billed about 3 h, EUR 0.4143 plus the IPv4. `down` verified the server, the Primary IPv4 and the SSH key gone. Hetzner then showed 0 servers and 0 Primary IPs; the 2 SSH keys are the standing unlabelled ones |
| Seed and spawn | Seed `1880465901402976865` (as in soaks 17-19): the server log's `Seed:` line, and `Data.RandomSeed` in the fetched `level.dat`. The world spawn is -48, 66, -64. `server.properties` has `spawn-protection=0` |
| Freshness | `run.log`: `fresh: no earlier run, join or scenario; started once; world 2091 of at most 4897 ticks`. `test-server.sh starts` gave `starts=1 files=1` after the run, before `down`. It was not run right after `up` this time; the runner's own check above covers it |
| The bot's session | Joined 00:30:44 (server log). The run's checks ended at 02:30:53 and the unit was stopped at 02:30:54 |

## The checks (`result.json`)
| Check | Result | Detail |
| --- | --- | --- |
| login_online | PASS | joined 00:30:48 by the runner's clock; UUID version 4, Mojang account |
| naming | PASS | 16 kinds, 0 unknown; entities 1 kind |
| no_crash | PASS | 120 min up, 25 samples, NRestarts 0 throughout, no agent exit |
| peak_memory | PASS | 657 MiB (target 850) |
| usd_per_hour | PASS | USD 0.017311/h (target 0.05; USD 0.034647 over 120 min, 142 completions) |
| agenda_done | PASS | `agenda done` at 00:39:47 (server log) |
| food_floor | PASS | lowest food 8 (floor 6; 122 food lines) |
| ate_when_low | PASS | 7 `low` lines, 7 fed (`ateWhenLow`: `{"low":7,"fed":7,"unfed":[],"undecided":[]}`) |
| deaths_reported | PASS | 1 death, reported |
| no_trap | PASS | no trap span or enclosed shelter |

## (a) The shelter: back-offs, repairs, fights and the death
- **#693's back-off lines: 0.** No `[shelter] … not fighting it for …` line and no `[night] … not fighting it first …` or repair-first line in the soak. No shelter fight loop either: the only fight from a shelter is the death below, with 2 hits.
- **Repairs: 0.** The one dig at a shelter (below) was answered by a burrow, not a repair.
- **Nights 1 and 3:** no hurt line, no dig, no fight. Night 1: in the shelter at -78, 63, -94 from 00:45:15 (`1819`) to 01:10:49 (`1851`). Night 3: at 42, 79, 57 from 02:05:15 (`3787`) to 02:30:47 (`3831`).
- **Night 2, the death** (shelter at -109, 63, -37 from 01:25:17, `2657`):

| Time | Line | What |
| --- | --- | --- |
| 01:47:16 | `2694` | `[night] zombie is digging the shelter at -109, 63, -38: checking at once, ready to repair` |
| 01:47:18 | `2696` | `health 20, and a zombie in reach at -110, 63, -38, and no way to back away: burrowing away from it (a step down first)` |
| 01:47:23 | `2698` | `burrowed 1 step into -109, 63, -36: out of its reach; sealed behind` |
| 01:47:28 | `2700` | `health 20, and a zombie in reach at -109, 63, -38: backing away into -109, 63, -35` |
| 01:47:30 | `2702` | hurt 8, health 20 → 12, by zombie; `hurt-detail`: two zombies at 0.7 m and 1.4 m, the bot at -108.6, 63, -35.3 |
| 01:47:31-32 | `2704`-`2705` | `[attack] reflex -> zombie#1319333`, `zombie#1485785` (both `hitOutOf shelter.js:532`) |
| 01:47:32 | `2706` | hurt 8, health 12 → 4 |
| 01:47:34 | `2708`, `2711` | hurt 1, health → 0 (`since 4 at 01:47:32`); `[death] died at -109, 63, -35` |
| 01:47:38 | `2718`-`2720` | the interrupted `action:backAway`'s output: `Broke dirt at x:-109.0, y:64.0, z:-35.0.` and `y:63.0` |

  The burrow sealed the cell it left, -109, 63/64, -37 (`burrow.js`, a side step's `seal: [p, p.offset(0, 1, 0)]`), and `burrowedInto` then moved the night routine's site to the burrow cell -36 (`night_routine.js:871`, `n.site = here`). So the back-away at 01:47:28 worked from -36: its target -35 is -36 plus south (`retreatPlan`'s `to = site + side`), and it runs only when the site has an open cell. `mobInReach` measures from the bot's feet (3 blocks, no wall test), so the zombie at -109, 63, -38 (`2700`) was 2.0 m away and counted as in reach. The open cell was most likely the seal at -37: if the seal was dirt, a zombie digs it in 15 ticks per block, but the bot held 5 cobble and the seal prefers sturdy blocks, and the journal does not say which block sealed it. **The journal does not name the open cell.** The back-away dug -109, 64/63, -35 (`2718`-`2720`) and two zombies reached the bot there. Where the second zombie came from is not in the journal. The bridge's attack counters are cumulative: the death line (`2710`) says `written bettercombat 12 … sight 30`, but the minute line at 01:16:40 (`2638`, the hen fight) already had 10 and 30. **The zombie fight added 2 hits and 0 sight refusals.** (My live report to the lead said "30 sight refusals" for this fight; that was wrong.)
- **After the respawn at the spawn (01:47:38-01:50:44):**
  - The bot respawned with nothing. `[shelter] pickaxe check: … inventory: none`. The death line (`2733`) lists what was lost: 80 dirt piles, 59 logs, 28 sticks, 16 dirt, rocks, seeds, 1 raw prime chicken and more, plus the tools.
  - **The 24 dirt.** No dig or collect line comes between the respawn and try 1, and the pickaxe check at 01:47:39 says `held: nothing`. Yet each failed placement says `held dirt in slot 37: 24 before, 24 after`, and the respawn prompt (01:51:15, `2776`) says `You now hold 24 dirt`. Before the death the client listed `- dirt:0: 28` (01:13:27, `2285`), and the death line's `lost` list (`2733`, the client's counts before and after) has `16 dirt:1` but no `dirt:0`. So **the bot held a dirt stack that no line accounts for**, and the logs do not show whether the server's hand held it. (21 `dirt:0` was still listed at 01:57:44, `3402`, after the table crafts at `3200` and `3264`, so the stack may well have been real.) The leading hypothesis is an inventory or held-slot desync after the respawn (owners' note 5).
  - **skills-rotn's reading (its soak 20 plan, section 2) is the held slot.** After a death respawn the 1.12 server's held slot is 0, while the client (mineflayer keeps `bot.quickBarSlot`, and `setQuickBarSlot` sends nothing for the same slot) keeps slot 1. Corpse Complex keeps the selected main-hand stack, the 24 dirt, at its old index (slot 37). So the stack was real and the server's hand was not holding it: each place was a use with slot 36's item (net-forge: most likely the spawn scroll, which places nothing). The resync moved the stack and `equipToHand` put it back into the same hotbar slot, so the second try was the same. net-forge confirms the mechanism on Forge's code; the slots themselves are not in the log, and the pickaxe checks' `held: nothing` at 01:47:39-40 (`2726`, `2732`) stays unexplained.
  - With that dirt the night routine tried a dirt shelter at -50, 64, -66. **Every block it placed did not stay**: try 1 (01:48:20, `2737`): 4 walls `the block did not stay (placed twice; now air; against dirt …; held dirt in slot 37: 24 before, 24 after (the slot was resynced between the tries))`, 5 more with nothing to place against. Then the hole shelter's roof at -50, 63, -66 and one deeper (`2741`, `2744`), the same way. Try 2 found no place within 4 blocks (`2748`), and at 01:50:07 `no shelter after 3 tries and a hole shelter` (`2751`); the bot kept away from mobs (no weapon) until morning, 37 s later (`2754`). No hurt line.
  - What is ruled out: spawn protection (`spawn-protection=0`; my live report guessed it); and the only entity named near the failed cell, `zombieawareness:entityscent at -50.00, 63.00, -66.00` (`2744`), which is a 0x0 scent marker and not collidable. The server log has no line for the reverted placements (`server.log:804`-`815`). Placements worked again later (the escape `placed 1` at 02:04, the night-3 shelter).

## (b) `ate_when_low`, `food_floor`
| `low` line | Time | Eat | Line |
| --- | --- | --- | --- |
| `2643` | 01:19:57 | spice leaf, 8 → 9, 2 s later | `2645` |
| `2662` | 01:27:47 | white mushroom, 1 s | `2664` |
| `2674` | 01:35:37 | white mushroom, 2 s | `2676` |
| `2686` | 01:43:28 | garlic, 2 s | `2688` |
| `3798` | 02:13:16 | cauliflower, 2 s | `3800` |
| `3810` | 02:21:06 | beet, 2 s | `3812` |
| `3822` | 02:28:57 | wild berries, 1 s | `3824` |

All 7 at food 8 with health 20; each eat gave 1 point. No `low` line was "not decided": the last one is 1 min 57 s before the end, and its eat came 1 s later. `food_floor`: the lowest food line is 8. The night-food lines: night 1 `food 20, held 18.9 points, the night needs about 0` (`1817`); night 2 `food 9, held 14.3, needs about 5.8: enough` (`2654`); after the respawn `food 12 (+5 saturation), held 0 points, needs about 0` (01:47:38, `2722`); night 3 `food 11, held 4.3, needs about 3.8: enough` (02:05:11, `3785`). I5: 0 of 4 short.

## (c) The full-inventory guard
- **`[shelter] inventory full: not crafting …`: 0. `… need(s) a free slot first`: 0. `[inventory] full: merged …`: 0.**
- **`[forge-bridge] craft result … thrown on the ground`: 0.** The 3 lines with "thrown on the ground" are refusals saying a craft *would* throw it.
- **`code=no-room`: 1**, `!craftRecipe("cobblestone", 1)` at 01:14:02 (`2379`): `Could not craft cobblestone: your inventory is full (no free slot, no stack of that cobble with room), and a craft from your rock kind would empty none of its rock stacks, so the cobble would be thrown on the ground. Free a slot first (!discard …)`. The collect's own cobble step said the same at 01:14:21 (`2439`).
- **Freeing the slot failed three times on a parser bug** (owners' note 1):

| Time | Line | The model's command | The reply |
| --- | --- | --- | --- |
| 01:14:13 | `2394` | `!discard("dynamictreesbop:yellowautumnseed", 3)` | `Invalid item type: dynamictreesbop:yellowautumnseeds. Did you mean dynamictreesbop:yellowautumnseed, …` |
| 01:14:14 | `2407` | the same | the same |
| 01:14:18 | `2419` | `!discard("dynamictrees:spruceseed", 11)` | `Invalid item type: dynamictrees:spruceseeds. Did you mean dynamictrees:spruceseed, …` |

  The fourth try, `!discard("rustic:ginseng", 5)` at 01:14:21, worked, and the cobble craft at 01:14:32 went through (`Successfully crafted contenttweaker:chalk_cobble:0`). These 3 are I8's "refused by design".
- **Other `[inventory]` lines:** 3 `no free slot: the stone_pickaxe swapped from the off hand into the main hand for the dig` (01:15:37, 01:15:41, 01:25:12); 6 `before equip: put the … on the cursor into slot N` (02:03:51-02:03:53, during the escape; each found a slot); and 1 `before equip: Dropped the animania:raw_prime_chicken on the cursor: no free slot for it.` (01:15:56, `2628`), in the same second as `Successfully killed animania:hen_rhode_island_red.` (the attack started 01:15:41). The death at 01:47 lists 1 raw prime chicken lost, so the bot held one then; the journal does not say whether it was this one.

## (d) `[collect] the drop of …` (#697), `no … yet`, short rock collects
- **197 `[collect] the drop of …` lines:**

| Outcome | Lines | By drop |
| --- | --- | --- |
| picked up | 182 | metamorphic rock 90, igneous rock 71, grass 8, sedimentary rock 7, dirt 5, dead bush 1 |
| still on the ground (`not picked up (still on the ground after N ms)`) | 14 | igneous rock 7, metamorphic rock 6, sedimentary rock 1 |
| another item | 1 | 00:32:27, `131`: `no drop seen, picked up after 2 ms, not pyrotech:rock (it gave 4 betterwithmods:dirt_pile)` |
| server, gone, none, stopped | 0 | – |

  Seen after a median 51 ms (max 347). Picked up after a median 677 ms (max 2,781; 135 s in all). The 14 left ones waited 1,397-1,760 ms each (22 s in all). **The waits added about 157 s** over the soak. The 14 left on the ground are all rocks (`621`, `632`, `991`, `1037`, `1879`, `1880`, `1882`, `2906`, `3316`, `3416`, `3450`-`3452`, `3460`).
- **`[collect] no … yet` lines: 2** (soak 19: 64), both `no stick yet from dynamictrees:leaves0` at 01:55:11 and 01:55:21 (`3176`, `3238`), `items near: none; the cell reads air`.
- **Rock collects that came back short:** 5 of 6 (00:32:30, `147`); 7 of 8 (00:38:46, `1011`); 2 of 6 (01:52:01, `2861`, with `Left 5 blocks for pyrotech:rock below y 82 alone (more than 2 under where this collect started)`, `2860`); 3 of 20 (01:57:49, `3448`; the next collect got 20, `3480`). At 00:37:25 a job collect got 42 and left 88 rocks below y 89 (`721`).
- **The crafting tables.** The bot placed tables at -21, 90, -139 (00:34:37, `529`) and -10, 74, -72 (00:40:18, `1154`) and left both; it found the second again after the death (01:55:05, `3158`). The one at 36, 85, -77 it placed and picked up again (00:37:52, `866`, `869` `Collected 1 crafting_table`). The `Left 1 block for crafting_table below y 81 alone` line in the same second (`868`) is about another table, not one of these three (they are at y 90, 85 and 74). (My live report said the collect floor kept the bot from taking its own table back; it did not.)

## (e) `no_trap`, escapes, dusk shelters and the mornings
- **`no_trap` PASS.** I1 is 1 episode: from 02:02:17 (`3553`) the model chased sheep (`!searchForEntity`, then `!attack` on three animals and `!forage`); `Path not found, but attempting to navigate anyway using destructive movements.` three times and 4 failed path attempts. Then a `[tree] up on a tree` climb down (02:03:06) and `!goToCoordinates(38, 73, 62, 2)` (02:03:11). At 02:03:41 `[escape] trapped at 28, 63, 51 after digging (1 cells searched, no walkable way to the sky)` (`3727`); `out at 30, 64, 49 (pathfinder; dug 0, placed 1) in 21.0 s` (`3738`). No trap span. `[trapped]` lines: 0.
- **The live checks** (`live-checks.txt`, 6 runs, 00:50-02:31): no_trap ok in all; I1 0 until the escape, then 1 at 02:11 and 02:31; I2, I6 and I10 0 throughout. I ran one more by hand at 02:04, just after the escape (the same I1 line; not in the file), and told the lead.
- **Dusk shelters:** 00:45:11 → in the shelter 00:45:15; 01:25:11 → 01:25:17; 02:05:11 → 02:05:15. Each time `the Scroll of New Life is not used at …: no walkable way out of … to 8 blocks`.
- **The mornings:** 01:10:49 `dug out of the shelter at -78, 63, -93`; 01:50:44 `back to work` (after the respawn, no shelter); 02:30:47 `dug out of the shelter at 41, 79, 57`, 7 s before the unit's stop. I2: 0.
- **The respawn walk:** 01:50:44 `moving at least 64 blocks from the spawn and 1 recent death spot` (`2755`); interrupted at 2 blocks (`2763`), an unstuck interrupt (01:51:15); `now 68 blocks from the spawn … at 2, 84, -110; the agenda resumes` (01:51:43, `2795`).
- **The kit after the death:** crude axe 01:54:26, crafting tools 01:54:50, stone axe 01:55:16 (`3200`), stone pickaxe 01:55:25 (`3264`), at the table it had left at -10, 74, -72.

## (f) The memory checks (`test/tools/soak-memory-checks.mjs`)
### I13: every `[memory] facts` field against the game
The checker: 77 misses in 1,238 verifiable fields of 117 facts lines; gate fail. By field: agenda 3, shelter blocks 7, failure 67; deaths, pickaxe, food held, collect, shelter, last death 0. **By hand all 77 are artefacts:**
- **Failure, 67 misses: `!craftRecipe("cobblestone", N)`** (5 for `(…, 1)`, 59 for `(…, 1) x2`, 3 for `(…, 4)`; first `981`, last `3036`). The memory is right: the commands failed (`[result] … ok=false code=missing` at 00:38:09 `973`, 00:40:07 `1103` and 01:13:20 `2248`), and `x2` is the two 00:38/00:40 failures, 2 min apart. The checker marks a command failed with `looksFailed(output)`, and the output `Cobblestone takes 4 rocks of one kind, and each kind makes its own cobblestone; you have …. Collect more with !collectBlocks(…)` matches none of its failure words. Since round 17 K the memory takes failures from the `[result]` line, so the checker should too (owners' note 2).
- **Shelter blocks, 2 misses one too high** (01:12:49 `2163`, said 9, checker 10; 01:13:54 `2350`, said 12, checker 13). The facts count follows each craft: 8 (01:12:39) → craft 1 → 9 (`2163`) → craft → 10 (01:12:54) → craft 2 → 12 (01:13:21) → craft → 13 (01:14:00). The checker counts a craft in its ±30 s window that came after the facts line, or the rock route's `Cobblestone from your rocks: N` plan line and the craft both.
- **Shelter blocks, 5 misses after the respawn** (01:51:16-01:54:24, `2783`-`2995`): the facts say `shelter blocks 0 of 14 (stone or cobble; 14 short; …), dirt 32`, where the facts' `dirt` counts dirt blocks plus dirt piles / 4 (at 01:57:44, 21 dirt and 40 piles, `3402`-`3404`, give `dirt 31`, `3377`); the checker's state is 32-33, from the standing goal's `you have 32; dirt (no pickaxe yet)`. Each text is right by its own rule, but **the two disagree on what counts** with no pickaxe (owners' note 3).
- **Agenda, 3 misses** (01:57:37-01:58:43, `3377`, `3414`, `3485`): the facts say `Agenda: done (before night it still keeps the shelter blocks)`; the checker read the standing goal's scripted job (`agenda step shelter_blocks: the scripted job`, server log 01:57:38) as a running step. The agenda was done (00:39:47).

### I14: shelter-block counts by the model
The checker: 0 of 12 claims wrong (8 unverifiable). By hand, **every reply that gives a shelter-block (or dirt) count: 12, 1 wrong.**

| Line | Time | The reply | Facts | |
| --- | --- | --- | --- | --- |
| `273` | 00:33:59 | `56 piles = 14 dirt blocks worth` | dirt 14 | right |
| `946` | 00:38:05 | `Still 5 cobble` | 5 (`899`; the craft of 4 came after, `954`) | right |
| `969` | 00:38:09 | `9 total so far` | 9 | right |
| `1117` | 00:40:10 | `15 cobble now` | 15 | right |
| `1477` | 00:42:17 | `15 shelter blocks` | 15 | right |
| `2169` | 01:12:53 | `that's 9 shelter blocks` | 9 (the next craft's result is `2174`) | right |
| `2188` | 01:13:02 | `That's 10 cobble — 4 still short` | 10 | right |
| `2234` | 01:13:19 | `That fills my 4-block gap` (with 10, before `!craftRecipe("cobblestone", 4)`) | 10 (`2225`) | right |
| `2311` | 01:13:37 | `Inventory confirms 12 cobble` | 12 | right |
| **`2483`** | 01:14:37 | **`that puts me at 15 shelter blocks, over the 14 needed`** | **14** (`2477`, `2496`) | **wrong** |
| `3385` | 01:57:44 | `Nine cobble of the 14` | 9 | right |
| `3422` | 01:57:49 | `I hold 9 cobble, 5 short of 14` | 9 | right |

Soak 19: 3 wrong.

### I15, sticky failures and `Your decisions:`
- **I15: 1 repeat** within 10 min: `!craftRecipe("stone_axe", 1)` at 00:37:41 (`823`) after 00:37:29 (`745`), with the first in the memory; the two failed for different reasons (no table, then 2 sticks short). Plans asked again after a defer: 0; 0 replies that drop or defer a target.
- **Sticky failures, by the oldest age the facts gave:** `!craftRecipe("stone_axe", 1)` 77 min; `!craftRecipe("cobblestone", 1) x2` 74 min; `!craftRecipe("cobblestone", 4)` and `(…, 1)` 45 min; `!placeHere("log:2")` and `!placeHere("crafting_table")` 39 min. The 77- and 74-min ones lasted through the death.
- **`Your decisions:` lines: 0.**

### Summaries, and the agenda against soak 19
- **Summaries: 0 calls** (I11: 28 chunks cut with no summary call).
- **The agenda**, minutes after the join (soak 19 in brackets): rocks done 1.9 [2.9]; crude axe done 2.6 [3.6]; crafting table done 3.7 [4.2]; stone pickaxe done 4.1 [4.6]; stone axe started 6.7 [7.7], done 7.1 [7.8]; **cobblestone 00:37:50-00:39:47, 2.0 min [0.25]**; **agenda done 9.1 [8.1]**. The cobblestone step took longer because the model crafted one cobble at a time and its rocks were split across kinds (`3 short of one kind`, `987`).

## (g) `click rejected:`, `[hands] idle:`, `[attack]`, `[tool] … broke`, hurt lines and deaths
- **`click rejected:`: 0** (I3: 0).
- **`[hands] idle:`: 4**: 01:13:20 and 01:14:21 (`the pickaxe is not in the off hand and the weapon is not in the main hand: re-arming`), 01:47:16 (`the weapon is not in the main hand`, as the zombie dug), 01:57:49 (both, after the new kit).
- **`[attack]`: 5**: `attack (pvp) -> creeper#735373` (01:12:21, `2111`); `attack (pvp) -> animania:hen_rhode_island_red#149` (01:15:41, `2624`); `reflex -> zombie#1319333` and `#1485785` (01:47:31-32); `hunt -> animania:ewe_dorset#467` (02:30:52).
- **The creeper:** the cowardice mode backed away from it 4 times (01:11:32-01:12:17). Then the model sent `!attack("creeper")` (01:12:18, `2108`), and it exploded: `hurt 9 health 20->11 (by creeper)` (01:12:23, `2112`). `Successfully killed creeper.` (01:12:38) is the explosion.
- **Hurt lines: 4** (the creeper, and the three in the death). I12: 0 unattributed.
- **`[tool] … broke`: 0.**
- **Deaths: 1** (01:47:34, slain by Zombie per the server log, `server.log:801`). I10: no loop.
- **Unstuck and cowardice interrupts:** unstuck 3 (`shelterBlocks` 00:37:27, `forage` 00:44:08, `leaveDeathArea` 01:51:15); cowardice 5 (01:11:32-01:12:17 the creeper, 01:52:06).
- **Planner wording:** sticks show as `2 ladderMat: you have none, so get 2 stick (any ladderMat)` (`822`, `3220`), the ore-dict group's name.

## (h) The LLM spend (`test/tools/soak-spend.mjs`) and `!getCraftingPlan`
| Window | Calls | Completion tokens | Reasoning tokens | USD |
| --- | --- | --- | --- | --- |
| Day 1 (00:30:46-00:45:11) | 78 | 26,561 | 25,042 | 0.017053 |
| Night 1 (00:45:11-01:10:49) | 0 | – | – | – |
| Day 2 (01:10:49-01:25:11) | 26 | 19,354 | 18,542 | 0.008076 |
| Night 2 (01:25:11-01:50:44) | 0 | – | – | – |
| Day 3 (01:50:44-02:05:11) | 38 | 15,417 | 14,380 | 0.009518 |
| Night 3 (02:05:11-02:30:47) | 0 | – | – | – |
| **Total** | **142** | **61,332** | **57,964** | **0.034647** |

- **USD 0.017311/h** over 120 min (the gate's; the tool agrees). **By day 0.0480/h** (43.4 min of day), **by night 0/h**.
- Reasoning is 94.5% of the completion tokens (max 7,780 in one call). Memory summaries: 0. Self-prompting: 25.3 min in 12 loop runs, 0.0823/h. Providers: Wafer 142.
- The standing goal's daily budget stopped the self-prompter once: `[agenda] standing goal budget spent: 5 min of self-prompting for day 2` (01:58:44, `3488`).
- **`!getCraftingPlan`: 0 calls. No stone-sword loop:** no `stone_sword`, tinder or twine craft, plan or collect.

## The soak invariants (`test/tools/soak-invariants.mjs`)
| Invariant | Soak 20 | Lines |
| --- | --- | --- |
| I1 trapped | 1 episode (1.8 min, 4 failed path attempts); **0 trap spans**; 1 escape, cleared in 21 s | `3553`, `3727`, `3738` |
| I2 enclosed morning | 0 still-enclosed hand-backs, 0 nights in the same shelter | – |
| I3 rejected clicks | 0 | – |
| I4 dig refused with a usable tool | 0 of 0 | – |
| I5 sunset food short | 0 of 4 food-for-the-night lines; 0 food runs | – |
| I6 starving | 0 food lines at 4 or less (lowest 8); 0 `no safe food` runs over 5 min; 0 starving hurt lines | – |
| I7 gate then act | 0 of 0 refusals | – |
| I8 refused command | 3 by design (the `!discard` seed names); 7 replies whose command never ran | `2394`, `2407`, `2419`; `106`, `1024`, `2089`, … |
| I9 false collect | 0 | – |
| I10 death loop | 0 loops (1 death) | `2711` |
| I11 summary cost | 0 summaries; 0% of the spend (M4 check 5: 28 chunks cut with no summary call) | – |
| I12 unattributed hurt | 0 | – |
| I13 memory facts | checker gate **fail**, 77 misses in 1,238 fields; **by hand all 77 are artefacts, 0 wrong facts** | (f) |
| I14 wrong-state claims | checker 0 of 12 (8 unverifiable); **by hand 1 of 12 shelter-block counts wrong, with the facts right** | `2483` |
| I15 repeated failures | 1 (0.5/h); plans asked again after a defer: 0 | `823` |

`invariants-baseline.json` gets the soak 20 row (`--table test/evidence/g4 --json`); the diff is that row only.

## Owners' notes
1. **skills-rotn (or the lead, for upstream code): `!discard` and every `ItemName` argument cannot name a Dynamic Trees seed.** `src/agent/commands/index.js`, the argument parser: `if (arg.endsWith('plank') || arg.endsWith('seed')) arg += 's'` turns `dynamictrees:spruceseed` into `spruceseeds`, which does not exist, and the reply suggests the exact name that was sent. The bot can never discard its tree seeds, which fill slots (11 spruce and 3 yellow autumn seeds at the death).
2. **harness-ops: I13's failure field should read the `[result] ok=false` line** (with `looksFailed` only for a command with no `[result]` line), as the memory has done since round 17 K. That clears the 67 cobble misses. The 2 off-by-one shelter-block misses and the 3 post-done scripted-job agenda misses are smaller checker follow-ups.
3. **skills-rotn: with no pickaxe, the facts and the standing goal count shelter blocks differently**: the facts say `shelter blocks 0 of 14 (stone or cobble; 14 short), dirt 32` while the standing goal says `you have 32; dirt (no pickaxe yet)`. With no pickaxe the shelter is built of dirt, so "14 short" tells the model to go on collecting.
4. **skills-rotn: the night-2 death.** After the burrow, the night routine's site was the burrow cell -36. `mobInReach` (3 blocks from the bot's feet, no wall test) counted the zombie at -38, 2.0 m away and most likely beyond an open seal cell at -37 (the journal does not name the open cell), so the routine backed away into -35 instead of repairing; two zombies reached it there. No repair was tried after `ready to repair`.
5. **net-forge: every block the night routine placed at the spawn after the respawn "did not stay"** (01:47-01:51, (a)), from a 24-dirt stack no line accounts for; whether the server's hand held it is not in the logs. The leading hypothesis is an inventory or held-slot desync after the respawn. skills-rotn's reading is the held slot: the server's held slot is 0 after a death respawn while the client keeps slot 1, and Corpse Complex keeps the 24 dirt at its old index, so the stack was real and the server's hand was not holding it (slot 36, most likely the spawn scroll, which lifescroll puts back at index 0). net-forge confirms the mechanism on Forge's code; the slots are not in the log, and `held: nothing` at 01:47:39-40 (`2726`, `2732`) stays unexplained. Spawn protection and the scent entity are ruled out. The fetched region files (`r.-1.-1.mca`, where the spawn is) are kept outside the repo for anyone who wants to look.

## Files
| File | What |
| --- | --- |
| `driver.log` | The unit's journal for the run (3,848 lines), redacted |
| `server.log` | The test server's log for the run's window (986 lines), redacted |
| `result.json` | The runner's result, redacted |
| `run.log` | The runner's console lines (14) |
| `live-checks.txt` | The six live checks (every 20 min) on the partial journal |
| `server-lifecycle.txt` | The two failed `up`s, the third `up`, `log … since-start`'s header, `starts`, `save-all flush`, the seed and spawn from `level.dat`, `spawn-protection`, `down` and the Hetzner counts after it |
