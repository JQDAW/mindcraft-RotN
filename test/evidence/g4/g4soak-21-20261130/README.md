# G4 soak 21: `g4-soak-2h` on the CX23 service (2026-11-30)

**Label: the twenty-first soak, run under the lead's written GO `G4-SOAK-21-20261130`. It is never G4 acceptance evidence.**
- **SMOKE-PASS, 10 of 10 checks**, with the ADR 0010 targets (850 MiB, USD 0.05/h). `result.json` marks the run not-gate (`gateValid: false`): the S-run reason from #436, and the step-7 runner's (a) no `ROTN_G4_ACCEPT` marker and (d) no gate/ctl hash confirmation.
- **The first soak on rotn-v0.1.27**, with net-forge's #703 (the held slot is sent again on every respawn) and skills-rotn's soak 20 S20a-c (#706, #708). The run went from 23:15:30 to 01:16:08 UTC, on one test server.
- **No death, and no hurt line at night** in three nights. The one hurt line is the morning-2 dig-out (00:37:59, `driver.log:2558`): `hurt 6 health 20->14 (by zombie)`, 2 s after the bot left by the west side with 6 hostile mobs near (see (a)). Because the bot never died, **#703's respawn held-slot line (watch item (b)) was not exercised**.
- **`no_trap` PASS** in the run and in all five live checks. I1 is 0; 2 short escapes (5.7 s and 5.2 s) cleared at once.
- **`ate_when_low`: 8 `low` lines, 8 fed**, each 1-2 s later; none "not decided". The lowest food line is 8.
- **The first dusk's shelter try failed on two Dynamic Trees trunk-shell cells** (-102, 68/69, -30), and the hole shelter found no place. 33 s later the bot was in a closed shelter at the same site. No line says how the two cells were closed (see (c), owners' note 2).
- **The memory checks (watch item (h)):**
  - **I13:** the checker reports 45 misses in 898 fields. **By hand, all 45 are checker artefacts; 0 wrong facts.** All are `!forage xN` counts: the memory merges a repeat by command and `[result]` code, and the checker counts every failed `!forage` whatever its code (owners' note 1).
  - **I14:** of the **16 replies that give a shelter-block count, 2 are wrong** (soak 20: 1 of 12; soak 19: 3 of 10), plus 1 hedged forecast that was one low.
  - **I15:** 9 repeats (soak 20: 2; soak 19: 0), 6 of them `!forage`. **Summaries: 0 calls. `Your decisions:` lines: 0.**
- **The agenda was done in 10.3 min** (soak 20: 9.1; soak 19: 8.1).
- **Cost: USD 0.014824/h** (the gate's), from 119 calls, all to Wafer. **By day 0.0408/h, by night 0/h.** Soak 20: 0.017311/h from 142 calls, by day 0.0480/h.
- **Rejected clicks: 0. `[tool] … broke`: 0. Craft results thrown on the ground: 0. Melee on a creeper: 0** (no creeper line at all).

Every address is redacted (`<ip>`): the CX23's, the dev server's and the test server's.

## Set-up
| | |
| --- | --- |
| Harness | Tag `rotn-v0.1.27`, which is develop `d712ea50`, in a fresh detached checkout. **`npm ci` was not run** (it is OOM-killed on the CX33). `node_modules` was copied from the harness-ops worktree's install, after `cmp` and `diff -r` showed that `package.json`, `package-lock.json` and `patches/` match the tag byte for byte. That install carries #703's mineflayer patch (re-applied there on 2026-11-29 after soak 20's stale install failed the e2e test). `patch-package --error-on-fail` then reported all 9 patches applied. `respawnHeldSlotSent` is in the installed `mineflayer/lib/plugins/inventory.js`. **`node --test packages/forge-bridge/test/respawn-held-slot-e2e.test.js` passed (1 of 1) in that checkout before `up`** (`server-lifecycle.txt`, preflight). Command: `run.mjs --scenario g4-soak-2h --service frcfld`, started once and not retried |
| GO marker | `ROTN_SERVICE_GO=G4-SOAK-21-20261130:frcfld:test-server-host-confirmed`. In `result.json`, `service.goId` is `G4-SOAK-21-20261130`, with no start error |
| The bot | The CX23 unit `mindcraft-rotn@frcfld`, on release `rotn-v0.1.27`, which the lead deployed through the gate. Before the run the unit was inactive and disabled, and the lead had reset its Mindcraft state (archive `frcfld-20261130T230550Z`). The human set the env `host` to the soak server and confirmed it at 23:15 UTC, with the file `root:root 600`. After the unit's systemd start (23:15:39, `driver.log:1`), the journal shows: `[settings] effective allow_insecure_coding=false` (`3`); `task_givers=["JQDAW"] allow_server_task_giver=false` (`4`); `[release] rotn-v0.1.27-d712ea503270` (`5`, the harness's commit); `[state] <bot> at start: tasks=absent agenda=absent memory=absent` (`14`); and `[forge-bridge] bettercombat attack: on` (`34`). There were three `Error with embedding model, using word-overlap instead.` lines at 23:15:45 (`15`-`17`) |
| Test server | `mcr-test-20261130-230801`, a CPX42 in nbg1: created 23:08:05, ready 23:11:04, with the watchdog `delete-after` at 2026-12-01T03:08:05Z (TTL 4 h). Mod Director: 1 pinned download and 337 jars of the pinned zip match, 0 extra mods. Deleted at 01:16:50: ran 128 min, billed about 3 h, EUR 0.4143 plus the IPv4. `down` verified the server, the Primary IPv4 and the SSH key gone. Hetzner then showed 0 servers and 0 Primary IPs (the lead saw the same at 01:16:52) |
| Seed and spawn | Seed `1880465901402976865` (as in soaks 17-20): the `Seed:` line right after `up` and in the server log (`server.log:1`), and `Data.RandomSeed` in the fetched `level.dat`. The world spawn is -48, 66, -64. `server.properties` has `spawn-protection=0` |
| Freshness | `test-server.sh starts` gave `starts=1 files=1` right after `up`, and `starts=1 files=2` after the run (the log rolled over once; still one start). `run.log`: `fresh: no earlier run, join or scenario; started once; world 5759 of at most 8913 ticks` |
| The bot's session | Joined 23:15:52 (`server.log:10`). The run's checks ended at 01:16:03 and the unit was stopped at 01:16:04 (`3288`) |

## The checks (`result.json`)
| Check | Result | Detail |
| --- | --- | --- |
| login_online | PASS | joined; UUID version 4, Mojang account |
| naming | PASS | 16 kinds, 0 unknown; entities 1 kind |
| no_crash | PASS | 120 min up, 25 samples, NRestarts 0 throughout, no agent exit |
| peak_memory | PASS | 641 MiB (target 850) |
| usd_per_hour | PASS | USD 0.014824/h (target 0.05; USD 0.029675 over 120 min, 119 completions) |
| agenda_done | PASS | `agenda done` at 23:26:08 (`server.log:532`) |
| food_floor | PASS | lowest food 8 (floor 6; 123 food lines) |
| ate_when_low | PASS | 8 `low` lines, 8 fed (`ateWhenLow`: `{"low":8,"fed":8,"unfed":[],"undecided":[]}`) |
| deaths_reported | PASS | no death |
| no_trap | PASS | no trap span or enclosed shelter |

## (a) Deaths, hurt lines and the 60 s before them
- **Deaths: 0.** No `[death]` line; the server log has no death message. I10: 0.
- **Hurt lines: 1**, in the morning-2 dig-out, not at night:

| Time | Line | What |
| --- | --- | --- |
| 00:35:53-00:37:23 | `2543`-`2551` | `morning: a zombie at -94, 69, -3 is within 8 blocks of the shelter at -95, 69, -2; staying in until it leaves (checking every 30 s, at most 2 min)`, four times |
| 00:37:53 | `2553` | `after 120 s a zombie at -94, 69, -3 has not moved; health 17, holds nothing, helmet none, sky light 12` (the mob's health) |
| 00:37:53 | `2554`, `2556` | `6 hostile mobs near: leaving the shelter at -95, 69, -2 by the side away from a zombie at -94, 69, -3`; `dig out: not the south side (no free cell within 3 blocks)` |
| 00:37:57 | `2557` | `dig out: the west side (a step up, 2 blocks)` |
| 00:37:59 | `2558`, `2559` | `hurt 6 health 20->14 (by zombie)`; `hurt-detail`: the bot at -97, 70.4, -0.8, `zombie@1.6m/swung-0s, zombie@2.8m/swung-0.3s, zombie@3.9m/swung-1.9s` |
| 00:38:09 | `2562` | `left the shelter at -96, 69, -2 on the side away from a zombie at -105, 70, -5; back to work` |
| 00:38:35-00:38:45 | `2578`-`2587` | `fight start zombie (open)`, `[attack] defendSelf -> zombie#1652994`, `fight end zombie killed after 10 s` (spartanweaponry:club_wood) |
| 00:38:57 | `2616`-`2620` | a second zombie, 1 swing, `fight end zombie stopped after 1 s`; `flee zombie_villager (outnumbered)` |
| 00:39:27-00:42:09 | `2667`, `2731`, `2836`, `3036` | `flee iceandfire:if_troll (dangerous)`, four times; the cowardice mode interrupted 4 actions |

  The bot's health was 14 at 00:38:40 and 20 again by 00:39:30 (`2694`). The west side was the side away from the waiting zombie, but three zombies were within 4 m of the dig-out cell (owners' note 3).
- **Night hurt lines: 0** in all three nights. No zombie dug at a shelter.

## (b) After a death: the held slot
**Not exercised: no death.** The journal has no `[forge-bridge] respawn: held slot N (window slot M) sent again …` line, as expected with no respawn. Every placement the night routine and the model made after 23:22:41 stayed (the shelters, the jump-places); the two `jump-failed` places at 23:22 (see (g)) were before any death.

## (c) The night: shelters, back-aways, burrows, repairs
- **`backing away`: 0. `burrowing`: 0. `[hands] at the back-away:` / `at the burrow:`: 0. Repairs: 0. `[night] the repair stopped: hit by …`: 0. `[shelter] … not placing more from it in this build`: 0. #693's back-off and repair-first lines: 0.** No mob dug at a shelter in any night, so none of these paths ran.
- **The first dusk, -103, 68, -30:**

| Time | Line | What |
| --- | --- | --- |
| 23:30:24 | `1715`, `1716` | `sunset is near: building a shelter`; `food 20 (+0 saturation), held 20.9 points, the night needs about 0: enough` |
| 23:30:24 | `1718` | `[forge-bridge] dig time: dynamictrees:trunkshell:6 is not in the dump, or its dumped hardness 0 is not used: prismarine's vanilla dig time (logged once)` |
| 23:30:37 | `1719` | `shelter try 1 of 3 failed (Shelter at -103, 68, -30 is not closed: 2 open (-102, 68, -30: dynamictrees:trunkshell is in it; -102, 69, -30: dynamictrees:trunkshell is in it); placed 7.); digging a hole shelter instead` |
| 23:30:38 | `1721` | `the hole shelter failed (found no place to dig a hole shelter)` |
| 23:31:08 | `1724`-`1727` | `Mode item_collecting finished executing`, `Picked up 2 items.` |
| 23:31:11 | `1729` | `in the shelter at -103, 68, -30 until morning` |
| 23:31:11 | `1730` | the scroll's way-out line: `east -102,68,-30 undergroundbiomes:igneous_cobble 1912 ms …, -102,69,-30 undergroundbiomes:igneous_cobble 1912 ms …` |
| 23:31:11 | `1731` | `the Scroll of New Life is not used at -103, 68, -30: no walkable way out … to 8 blocks` |

  So the two trunk-shell cells held igneous cobble 33 s after try 1 failed. **No line says how**: there is no `shelter try 2 of 3` line, and the 2 items picked up at 23:31:08 are not named (owners' note 2). The night then passed with no hurt line.
- **The three nights:**

| Night | Sunset (line) | Shelter | Food for the night | Morning |
| --- | --- | --- | --- | --- |
| 1 | 23:30:24 (`1715`) | -103, 68, -30 from 23:31:11 (`1729`), after try 1 failed (above) | food 20, held 20.9, needs about 0 | 23:55:53 a zombie_villager at -102, 68, -29 (`1756`); 23:56:54 `dig out: not the east side (a falling block over -101, 69, -30)` and `not the north side (no firm floor under -103, 68, -31 …)` (`1759`, `1760`); 23:56:57 `dug out of the shelter at -104, 68, -30; back to work` (`1762`) |
| 2 | 00:10:20 (`2498`) | -95, 69, -2 from 00:10:23 (`2501`) | food 9, held 20.9, needs about 5.8: enough | the zombie wait and the west dig-out, (a); `back to work` 00:38:09 (`2562`) |
| 3 | 00:50:20 (`3247`) | -129, 68, -16 from 00:50:29 (`3250`) | food 12, held 14.1, needs about 2.8: enough | 01:15:53 a zombie at -128, 68, -15 (`3286`), 11 s before the unit's stop |

  Scroll lines: nights 1 and 2 `no walkable way out … to 8 blocks`; night 3 `81 blocks from the spawn (it needs 100)` (`3251`); morning 1 `51 blocks from the spawn` (`1761`); morning 2 `the bot is at -127, 69, -9, more than 8 blocks from it` (`2561`).

## (d) Refused commands
**16 `[result] … ok=false` lines**, by code:

| Code | Count | Lines |
| --- | --- | --- |
| `nothing-ripe` (`!forage`) | 6 | `1468`, `1504`, `2051`, `2193`, `2435`, `3123` |
| `foraged-here` (`!forage`) | 3 | `2084`, `2118`, `2155` |
| `jump-failed` (`!placeHere("crafting_table")`) | 2 | `786`, `820`, see (g) |
| `not-held` (`!placeHere("crafting_table")`) | 1 | `1190` |
| `missing` (`!craftRecipe("stick", 1)`) | 1 | `1334`: `Get 1 planks (any plankWood) first …` |
| `out-of-reach` (`!attack` a hen 43 blocks away) | 1 | `2230` |
| `unreachable` (`!attack` the hen, `no closer and no hit for 10 s; leaving it alone for 5 min`) | 1 | `2274` |
| `provoked-only` (`!attack` a rooster) | 1 | `3160`: `Not attacking animania:rooster_rhode_island_red: it attacks only when hurt, and it has not hurt you.` |

- **The forage refusals:** `nothing-ripe` reads `No ripe wild food within 24 blocks (wildberry bushes with berries, ripe herbs, HarvestCraft gardens)`, three times with `Seen, not taken: … minecraft:brown_mushroom (forage never takes mushrooms)`. `foraged-here` reads `Not foraging: you foraged within 24 blocks of here 9 s ago and found nothing ripe; it does not grow back that fast. Go 24 or more blocks away first, or hunt (!searchForEntity).` One forage worked (23:29:22, `1616`, kale).
- **Failures with no `[result]` line** (judged from the output): `!searchForEntity("pig", 64)` twice (`Could not find any pig in 64 blocks`, 00:00:15 and 00:43:28); `!collectBlocks("mossy_cobblestone", 3)` (00:41:31, `Collected 0`: each block gave 4 rocks, see (g)); `!consume("brown_mushroom")` (00:43:34, `brown_mushroom is not food on this pack: nothing to eat.`).
- **The creeper refusal text: not shown** (no creeper came near). **Melee on a creeper: 0.**
- I8: 0 refused by design; 7 replies whose command never ran (first `101`, `800`, `836`).

## (e) `no_trap`, escapes, dusk shelters and the mornings
- **`no_trap` PASS.** I1 is 0 episodes. **2 escape episodes, both cleared:**
  - 00:43:51 (`3209`-`3216`): `[trapped] at -157, 62, 1, idle: the escape runs (day budget)`; `stuck at -157, 62, 1 in water`; `out at -154, 63, 3 (pathfinder; dug 0, placed 0) in 5.7 s`.
  - 00:44:26 (`3226`-`3231`): `trapped at -125, 66, -15 after digging (1 cells searched, no walkable way to the sky)`; `out at -126, 69, -15 (pathfinder; dug 0, placed 0) in 5.2 s`.
- **The live checks** (`live-checks.txt`, 5 runs, 23:36-00:56): `no_trap` ok, I1, I2, I6 and I10 0 in every run (the last one, at 00:56, shows the 2 cleared escapes).
- **Dusk shelters and mornings:** see the nights table in (c). I2: 0 still-enclosed hand-backs, 0 nights in the same shelter. Each morning with a mob near waited (1 min on morning 1, the 2-min cap on morning 2).

## (f) `ate_when_low`, `food_floor`
| `low` line | Time | Eat | Line |
| --- | --- | --- | --- |
| `2507` | 00:13:08 | beans, 8 → 9, 2 s later | `2509` |
| `2519` | 00:20:59 | white mushroom, 2 s | `2521` |
| `2531` | 00:28:50 | kale, 1 s | `2533` |
| `2545` | 00:36:40 | garlic, 2 s | `2547` |
| `2694` | 00:39:30 | garlic, 2 s | `2702` |
| `3045` | 00:42:12 | turnip, 2 s | `3051` |
| `3266` | 01:04:14 | turnip, 2 s | `3268` |
| `3278` | 01:12:05 | rhubarb, 1 s | `3280` |

All 8 at food 8 with health 20; each eat gave 1 point. The model also ate bread at 00:43:39 (9 → 12, `3196`). No `low` line was "not decided": the last is 3 min 58 s before the end, fed 1 s later. `food_floor`: the lowest food line is 8. I5: 0 of 3 food-for-the-night lines short.

## (g) Crafts, placements and the `[collect]` drops
- **`[forge-bridge] craft result … thrown on the ground`: 0. `code=no-room`: 0. `[inventory] full: merged …`: 0.** No `[inventory]` line at all.
- **The two `!placeHere` `jump-failed` lines at 23:22:**

| Time | Line | The reply |
| --- | --- | --- |
| 23:22:29 | `786`, `788` | `Could not place crafting_table at 7, 75, -172: you are in that cell, and the jump-and-place did not take (still at 7, 75, -172): the crafting_table did not stay at 7, 75, -172 (it is air).` |
| 23:22:36 | `820`, `822` | the same at 2, 75, -170 |

  Both came right after the unstuck mode moved the bot (`Moved away from (2, 76, -175) to (7, 75, -172)`, 23:22:23, `767`-`770`), and after each the model sent `!moveAway(2)`. The third try at 23:22:41 worked: `Placed crafting_table at 2, 77, -176 by jumping and putting it under you` (`858`), and the stone axe was crafted at 23:22:44 (`876`). Why the jump did not lift the bot is not in the journal. The bot left that table there; at 23:27:23 the model's next `!placeHere("crafting_table")` was refused `not-held` (`1190`), and it crafted a new table (23:27:31, `1253`; its crafting tools used up the stone axe, made again at 23:27:39, `1291`) and left that one at -56, 64, -85 too.
- **`[collect] the drop of …`: 156 lines:**

| Outcome | Lines | By drop |
| --- | --- | --- |
| picked up | 121 | metamorphic rock 51, igneous rock 40, sedimentary rock 12, brown mushroom 8, grass 6, dirt 4 |
| still on the ground (`not picked up (still on the ground after N ms)`) | 26 | metamorphic rock 9, igneous rock 7, dirt 4, brown mushroom 4, sedimentary rock 2 |
| gone with no pickup by the bot | 6 | dirt 5, grass 1 |
| another item (`not mossy_cobblestone (it gave 4 pyrotech:rock:0)`) | 3 | mossy cobblestone 3 (00:41:28-00:41:31) |

  Seen after a median 54 ms (max 260). Picked up after a median 683 ms (max 3,105; 101 s in all). The 26 left waited 1,331-1,694 ms each (39 s in all).
- **`[collect] no … yet`: 4** (soak 20: 2), all sticks: `no stick yet from dynamictrees:oakbranch` (23:18:51, `241`) and 3 `from dynamictrees:leaves0` (23:18:59-23:19:00, `269`-`271`), `items near: none`.

## (h) The memory checks (`test/tools/soak-memory-checks.mjs`, with #705's and #707's fixes)
### I13: every `[memory] facts` field against the game
The checker: 45 misses in 898 verifiable fields of 103 facts lines; gate fail. By field: failure 45; agenda, deaths, pickaxe, food held, shelter blocks, collect and shelter 0. **By hand all 45 are artefacts; 0 wrong facts.**
- **All 45 are `!forage xN`** (`2127`-`3148`). Since round 17 K (#675) the memory merges a repeat into `xN` only when the command **and its `[result]` code** match (`memory_facts.js` `recordFailure`, key `cmd` + `code`). The checker's xN test counts every failed `!forage` run in the chain, whatever the code. The forage failures by code:
  - `foraged-here`: 23:59:28, 23:59:37, 23:59:48 → the facts say `x2`, then `x3`. Right.
  - `nothing-ripe`: 23:28:20 and 23:28:37 → `x2`; 23:59:20 → a new entry, `x2` with 00:00:13 and `x3` with 00:01:40; 00:43:25 → a new entry. Right.

  For example at 23:59:40 (`2127`) the facts say `!forage x2: Not foraging: …` (the two `foraged-here`) and `!forage: No ripe …` (23:59:20); the checker counted 3 failed `!forage` runs within 5 min and marked `x2` a miss.

### I14: shelter-block counts by the model
The checker: 0 of 20 claims wrong (17 unverifiable). By hand, **every reply that gives a shelter-block (or dirt) count: 16, 2 wrong, plus 1 hedged forecast one low.** Each time the facts line just before had the right count.

| Line | Time | The reply | Facts | |
| --- | --- | --- | --- | --- |
| `313` | 23:19:12 | `Need 14 dirt = 56 dirt piles` | 0 of 14 | right |
| **`376`** | 23:20:11 | **`Got 56 more piles — that's 112 total, way past the 14 blocks needed`** | **dirt 14** (56 piles; no dirt before the collect, `306`) | **wrong** |
| `902` | 23:22:52 | `need 14, have 0` | 0 | right |
| `951` | 23:23:20 | `2 cobble made` | 2 | right |
| **`1075`** | 23:26:13 | **`13 cobble now — one short of 14`** | **10** (`1068`) | **wrong** |
| `1091` | 23:26:19 | `4 cobble … takes me to 14 shelter blocks` | 10, then 14 | right |
| `1667` | 23:29:37 | `blocks 14/14` | 14 | right |
| `1793` | 23:57:04 | `I need 9 more blocks` | 5 | right |
| `1848` | 23:58:20 | `Converted spare rocks into 6 cobble` | 5 → 11 | right |
| `1902` | 23:58:23 | `11 cobble now. Still 3 short of 14` | 11 | right |
| `1933` | 23:58:35 | `12 cobble now. Two more to hit 14` | 12 | right |
| `1974` | 23:58:56 | `That should make 14 blocks. Verifying: !inventory` | 15 (`1967`) | a forecast one low, checked at once |
| `2030` | 23:59:01 | `15 blocks — goal met` | 15 | right |
| `2661` | 00:39:16 | `need 7 more shelter blocks` | 7 | right |
| `2780` | 00:40:08 | `Still need 6 more shelter blocks` | 8 | right |
| `2966` | 00:41:24 | `that covers my last 3 shelter blocks` | 11 | right |

Two more wrong-state claims, about places, not counts: `~35 blocks from the last forage try` (23:59:37, `2116`) and `~27 blocks from my last forage spots` (23:59:48, `2153`); each `!forage` was refused `foraged-here` (within 24 blocks). The model then corrected itself (`only ~10 blocks`, `2134`; `only ~9 blocks`, `2170`).

### I15, sticky failures and `Your decisions:`
- **I15: 9 repeats** within 10 min (4.48/h; 7 after a facts line named the failure) of 20 failed commands:
  - `!forage()` 6 (23:28:37, 23:59:28, 23:59:37, 23:59:48, 00:00:13, 00:01:40): the model moved between tries, but 3 times less than 24 blocks;
  - `!placeHere("crafting_table")` 2 (23:22:36 after 23:22:29, both `jump-failed`; 23:27:23 `not-held`);
  - `!attack("animania:hen_rhode_island_red")` 1 (00:00:49 `unreachable` after 00:00:18 `out-of-reach`).

  Plans asked again after a defer: 0.
- **Sticky failures, by the oldest age the facts gave:** `!searchForEntity("pig", 64)` and the two hen `!attack` failures 43 min (the last facts line, 00:43:40, `3205`); the two `!forage` entries 42 min; `!placeHere("crafting_table")` `jump-failed` 38 min and `not-held` 34 min (last at 00:00:59, `2320`); `!craftRecipe("stick", 1)` 32 min. **The oldest failure in the facts was 43 min old** (soak 20: 77 min, through the death; soak 19: 74 min). The model makes no calls at night, so the facts lines stop at 00:43:40.
- **`Your decisions:` lines: 0.**

### Summaries, the agenda, and the comparison with soaks 19 and 20
- **Summaries: 0 calls** (I11: 24 chunks cut with no summary call).
- **The agenda**, minutes after the join (soak 20, soak 19 in brackets): rocks done 2.0 [1.9, 2.9]; crude axe done 4.4 [2.6, 3.6]; crafting table done 4.75 [3.7, 4.2]; stone pickaxe done 5.2 [4.1, 4.6]; stone axe started 6.5 [6.7, 7.7], done 6.9 [7.1, 7.8]; **cobblestone 23:22:46-23:26:08, 3.4 min [2.0, 0.25]**; **agenda done 10.3 [9.1, 8.1]**. In this release the `shelter_blocks` step started at 2.5 min (23:18:23, `server.log:178`), before the crude axe: the model dug 56 dirt piles by hand (23:19:12-23:20:08). The shelter-blocks job then ran twice inside the agenda (23:21:07-23:22:21, +0, `stopped`; the unstuck mode interrupted `action:shelterBlocks` at 23:22:23; 23:23:42-23:26:04, +7).

| Measure | Soak 19 | Soak 20 | Soak 21 |
| --- | --- | --- | --- |
| I13 wrong facts by hand (checker misses) | 0 (5) | 0 (77; 5 with #705) | **0 (45, all `!forage xN`)** |
| I15 repeats within 10 min | 0 | 1 (2 with #705) | **9** (6 `!forage`) |
| I14 shelter-block counts wrong, by hand | 3 of 10 | 1 of 12 | **2 of 16** (+1 forecast one low) |
| Oldest failure in the facts | 74 min | 77 min (through the death) | **43 min** |
| `Your decisions:` lines / summaries | 0 / 0 | 0 / 0 | 0 / 0 |
| Agenda done | 8.1 min | 9.1 min | **10.3 min** |
| Calls, USD per hour (gate) | 110, 0.012579 | 142, 0.017311 | **119, 0.014824** |
| By day: USD/h, calls/h | 0.0347, 151 | 0.0480, 196 | **0.0408, 164** |
| By night | 0 | 0 | 0 |

## (i) `click rejected:`, `[tool] … broke`, `[attack]`, interrupts and the LLM spend
- **`click rejected:`: 0** (I3: 0). **`[tool] … broke`: 0.**
- **`[hands] idle:`: 1**: 00:39:34 (`2729`), `the pickaxe is not in the off hand and the weapon is not in the main hand: re-arming`, after the morning-2 fights.
- **`[attack]`: 3**: `attack (pvp) -> animania:hen_rhode_island_red#148` (00:00:39, `2272`; no hit, see (d)); `defendSelf -> zombie#1652994` and `#1420510` (00:38:36, 00:38:57).
- **Interrupts (`[reflex] … interrupted`):** unstuck 3 (`shelterBlocks` 23:22:23, `collectBlocks` 23:23:14, `moveAway` 23:30:10), self_defense 2 (00:38:45, 00:39:03), cowardice 4 (the troll, 00:39:31-00:42:12).
- **`!getCraftingPlan`: 1 call** (23:27:26, `1206`, `crafting_table`). No stone-sword loop: no `stone_sword` line.

| Window | Calls | Completion tokens | Reasoning tokens | USD |
| --- | --- | --- | --- | --- |
| Day 1 (23:15:54-23:30:24) | 69 | 29,181 | 27,426 | 0.017051 |
| Night 1 (23:30:24-23:55:53) | 0 | – | – | – |
| Day 2 (23:55:53-00:10:20) | 29 | 9,018 | 8,247 | 0.006705 |
| Night 2 (00:10:20-00:35:53) | 0 | – | – | – |
| Day 3 (00:35:53-00:50:20) | 21 | 12,326 | 11,732 | 0.005919 |
| Night 3 (00:50:20-01:15:53) | 0 | – | – | – |
| **Total** | **119** | **50,525** | **47,405** | **0.029675** |

- **USD 0.014824/h** over 120 min (the gate's; `soak-spend.mjs` agrees). **By day 0.0408/h** (43.6 min of day, 164 calls/h), **by night 0/h**. Overall 59.5 calls/h (soak 20: 71/h).
- Reasoning is 93.8% of the completion tokens (max 4,661 in one call). Memory summaries: 0. Self-prompting: 21.2 min in 7 loop runs, 0.0839/h. Providers: Wafer 119.
- The standing goal's daily budget stopped the self-prompter twice: `5 min of self-prompting for day 1` (00:02:00, `2462`) and `for day 2` (00:43:51, `3208`).

## The soak invariants (`test/tools/soak-invariants.mjs`)
| Invariant | Soak 21 | Lines |
| --- | --- | --- |
| I1 trapped | 0 episodes; **0 trap spans**; 2 escapes, cleared in 5.7 s and 5.2 s | `3211`, `3226` |
| I2 enclosed morning | 0 still-enclosed hand-backs, 0 nights in the same shelter | – |
| I3 rejected clicks | 0 | – |
| I4 dig refused with a usable tool | 0 of 0 | – |
| I5 sunset food short | 0 of 3 food-for-the-night lines; 0 food runs | – |
| I6 starving | 0 food lines at 4 or less (lowest 8); 0 `no safe food` runs over 5 min; 0 starving hurt lines | – |
| I7 gate then act | 0 of 0 refusals | – |
| I8 refused command | 0 by design; 7 replies whose command never ran | `101`, `800`, `836`, … |
| I9 false collect | 0 | – |
| I10 death loop | 0 loops (0 deaths) | – |
| I11 summary cost | 0 summaries; 0% of the spend (M4 check 5: 24 chunks cut with no summary call) | – |
| I12 unattributed hurt | 0 | – |
| I13 memory facts | checker gate **fail**, 45 misses in 898 fields; **by hand all 45 are artefacts (`!forage xN`), 0 wrong facts** | (h) |
| I14 wrong-state claims | checker 0 of 20 (17 unverifiable); **by hand 2 of 16 shelter-block counts wrong, with the facts right** | `376`, `1075` |
| I15 repeated failures | 9 (4.48/h); plans asked again after a defer: 0 | (h) |

`invariants-baseline.json` gets the soak 21 row (`--table test/evidence/g4 --json`); the diff is that row only.

## Owners' notes
1. **harness-ops: I13's `xN` test should key the chain on the `[result]` code**, as `recordFailure` does (`cmd` + `code`, or `why` for a failure with no code). That clears all 45 `!forage xN` misses. A follow-up PR, with this journal as its test.
2. **skills-rotn: the first dusk's shelter at -103, 68, -30.** Try 1 failed on two Dynamic Trees trunk-shell cells (-102, 68/69, -30; the bridge logs `trunkshell:6` as not in the dump, hardness 0 not used), the hole shelter found no place, and 33 s later the bot was in a closed shelter at the same site with igneous cobble in both cells. No `shelter try 2` line, and no line names what closed them or the 2 items picked up at 23:31:08.
3. **skills-rotn: morning 2 left after the 2-min cap with `6 hostile mobs near`**, by the side away from the one waiting zombie; the dig-out cell had zombies at 1.6, 2.8 and 3.9 m, and the bot lost 6 health 2 s later (`2558`, `2559`). It fought one, fled the rest and a troll, and recovered.
4. **skills-rotn: the model's counts.** 2 wrong shelter-block counts (`112 total` piles for 56, `13 cobble` for 10), each with the facts right just before; and 2 wrong distances to the last forage spot, which led to 3 `foraged-here` refusals in 20 s.
5. **net-forge or skills-rotn (info): the two `jump-failed` table places at 23:22** came right after the unstuck mode moved the bot; the jump did not lift it, and the journal does not say why. The third try worked 5 s later.

## Files
| File | What |
| --- | --- |
| `driver.log` | The unit's journal for the run (3,297 lines), redacted |
| `server.log` | The test server's log for the run's window (1,022 lines), redacted |
| `result.json` | The runner's result, redacted |
| `run.log` | The runner's console lines (15) |
| `live-checks.txt` | The five live checks (every 20 min) on the partial journal |
| `server-lifecycle.txt` | The preflight (#703's patch and the held-slot e2e test in the batch checkout), `up`, `starts` and the seed after `up`, `log … since-start`'s header, `starts` after the run, `save-all flush`, the seed and spawn from `level.dat`, `spawn-protection`, `down` and the Hetzner counts after it |
