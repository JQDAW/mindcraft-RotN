# forge-bridge

A Forge 1.12.2 (FML protocol 2) client plugin for node-minecraft-protocol (nmp), aware of RoughlyEnoughIDs (REID). It lets Mindcraft's mineflayer bot join a Rebirth of the Night 3.3.4 server.

- Decision: `docs/adr/0003-forge-bridge-approach.md`. Spec: `docs/research/fml-spec.md` (sections 1-4, 6 and R).
- Owner: net-forge. Plain ES modules, no build step, no dependencies beyond the root `node_modules`.
- Written fresh from the Forge 1.12.x source behaviour described in the spec. No code was copied or translated from minecraft-protocol-forge, MCC, Velocity or BungeeCord (see `THIRD_PARTY.md`).

## How Mindcraft uses it

With `auth: "microsoft"`, `initBot` refuses to start (it throws before any bot or socket exists) in three cases (`src/auth-guard.js`):

- `MINDCRAFT_PROFILES_FOLDER` is unset. nmp would otherwise use its shared default cache.
- The folder is inside a git work tree, as given or at its real path. This check is read-only.
- `DEBUG` could enable prismarine-auth's output. That output prints access and refresh tokens, and `main.js` cannot clear `DEBUG` before its imports load. The rule is deliberately strict, so a future sub-namespace cannot print tokens either:
  - It refuses if any enabled pattern starts with `prismarine-auth` (`prismarine-auth`, `prismarine-auth:*`, `prismarine-auth:live`) or is a glob that could reach such a name (`*`, `prismarine*`, `*auth`).
  - Only a plain prefix skip turns it off: `-prismarine-auth*`, `-prismarine*` or `-*`. An exact skip such as `*,-prismarine-auth` is still refused, because it leaves sub-namespaces on.
  - The same rule is applied to the live `debug` instance that prismarine-auth resolves.
  - To fix a refusal: unset `DEBUG`, narrow it (for example `DEBUG=minecraft-protocol`), or add `-prismarine-auth*`.

It never shows a device code. The default `onMsaCode` (`quietMsaCodeHandler`) logs only `device-code login needed, see coord/NEEDS-HUMAN.md`, never the code, message or URL. prismarine-auth then **keeps polling until the code expires (about 15 min) and the login fails with an error**. The fix is the human's login (`tools/msa-login.mjs`). A caller can pass its own handler instead (`initBot(name, { onMsaCode })`): g1-driver exits 3 at once.

**Profile-fetch diagnostics** (`src/auth-diagnostics.js`, G2 batch 2). prismarine-auth swallows a failed Minecraft profile fetch: it reports the cause only through `debug('prismarine-auth')`, which the guard forbids. nmp then throws "Failed to obtain profile data" with no cause. So `initBot` wraps prismarine-auth's `fetchProfile` (the copy nmp loads), and a failure logs one line:

```
[forge-bridge] Minecraft profile fetch failed after 812 ms: HTTP 429 Too Many Requests (Error)
[forge-bridge] Minecraft profile fetch failed after 20013 ms: no HTTP response (TypeError; cause Error ETIMEDOUT)
```

- **What it logs:** the status number, its standard name (from `node:http`), the error class, a network cause's class and code, and the time taken.
- **What it never logs:** the error message (prismarine-auth puts the response body in it), bodies, headers, the token, or the profiles folder. Names and codes must match a strict identifier pattern before they are logged.
- **Behaviour is unchanged:** the error is rethrown as it was.
- **Errors before login** (#72 review). mineflayer's default error logger (`logErrors`) prints whole error objects, and prismarine-auth's `checkStatus` puts the full HTTP response body in the message (Xbox user, device and title auth, Live refresh). So `initBot` turns that logger off.
  - **Before login** it logs only `classifyBeforeJoinError`'s facts: class, code, status and kind, never the message.
  - **After login** errors print as mineflayer printed them.
  - A listener is always attached (`attachBotErrorLogger`), a no-op with `hideErrors`, so an `error` never throws as unhandled.
- **prismarine-auth's own output** (`patches/prismarine-auth+3.1.1.patch`, lead-approved). The patch reduces it to status, class and code (`Util.errorSummary`):
  - `Error refreshing token` (Live and MSA) no longer prints the error object;
  - a non-200 Live device-code request prints its status, not its body;
  - an MSA device-code failure no longer prints the serialized MSAL error;
  - each failed poll of the Live device-code loop prints a summary (`[live] device code polling error (Error, expired_token)`), not the error object; the OAuth error code is attached as `code`;
  - XSTS errors carry `err.xerr`, and an unknown XErr's message no longer includes the response JSON.

`initBot` in `src/utils/mcdata.js` passes `createForgeConnect(...)` as nmp's `connect` option. nmp calls it after authentication. It then:

1. Pings the server. If the status response has `modinfo.type == "FML"`, it uses that mod list. If the ping fails, it falls back to `FORGE_MODLIST_FILE`.
2. Calls `attachForgeBridge(client, { modList })`. This sets `client.tagHost = '\0FML\0'` (never `fakeHost`). It adds the protocol overrides to `client.customPackets`. The REID overrides are included only if the mod list contains `jeid`.
3. Opens the socket.

After Login Success, the bridge runs the client handshake. Forge's client states and the messages sent:

| Client state | Trigger | Bot sends |
| --- | --- | --- |
| HELLO | ServerHello | REGISTER, ClientHello, then the server's own ModList |
| WAITINGSERVERDATA | server ModList | ack 2 |
| WAITINGSERVERCOMPLETE | each RegistryData, until the last (`hasMore = false`) | ack 3 |
| PENDINGCOMPLETE | server ack | ack 4 |
| COMPLETE | server ack | ack 5 |

Each ack value is the ordinal of the client's own state.

The bridge also decodes the other Forge and REID channels:

- `FML|MP` multipart reassembly.
- `FML`: EntitySpawn and OpenGui (FastWorkbench's becomes an `open_window`; see "Mod GUIs" below).
- `FORGE`: DimensionRegister and FluidIdMap.
- `jeid`: REID biome messages.

`bot.forge.bridge` exposes:

- `registries`: a RegistrySnapshot with name/id maps for every registry.
- `serverMods`, `serverChannels`, `overrideDimension`.
- `stats` and `lastKick`.
- Events: `registries`, `handshakeComplete`, `entitySpawn`, `openGui`, `jeid`, `kick` and `parseError`.

### Environment switches

| Variable | Meaning |
| --- | --- |
| `FORGE_BRIDGE` | `auto` (default): attach when the ping reports FML. `on`: require it. `off`: never. |
| `FORGE_CAPTURE` | `1`: write `captures/raw/<bot>-<time>.jsonl` (git-ignored). Any other value is used as the file path. |
| `FORGE_PING_TIMEOUT_MS` | Total status-ping budget, retry included (default 15000). Only a fast failure (under 3 s, such as a refused or dropped connect) is retried, once, 1 s later and within what is left. A ping that times out goes straight to the `FORGE_MODLIST_FILE` fallback. Keep it well under Mindcraft's `spawn_timeout` (30 s). g1-driver maps `ROTN_DRIVER_PING_TIMEOUT_MS` to it. |
| `FORGE_MODLIST_FILE` | Ping JSON to use when the live ping has no mod list. The pinned one is `test/fixtures/rotn-3.3.4/ping.json`. |
| `FORGE_BC_ATTACK` | `on` or `off`: Better Combat's attack packet for `bot.attack` (see below). It wins over `settings.bc_attack`; the default is off. Any other value is warned about and ignored. |
| `MINDCRAFT_PROFILES_FOLDER` | Per-bot Microsoft token cache, outside the repo. Becomes nmp's `profilesFolder`. |
| `PROTODEF_LOG_PARTIAL=1` | Turns protodef's "partial packet" console line back on (`patches/protodef+1.19.0.patch`). |
| `MINDCRAFT_PLACE_BLOCK_TIMEOUT_MS` | How long `bot.placeBlock` waits for the server's block update before it fails ("Event blockUpdate:... did not fire within timeout"). The default is 500 ms (Mindcraft's value; upstream mineflayer uses 5000). It wins over `settings.place_block_timeout_ms` and must be an integer from 50 to 60000; any other value is warned about and ignored. A successful placement returns as soon as the update arrives, so a larger value only delays real failures. `bot.placeBlockTimeout` changes it at runtime, and `bot._placeBlockWithOptions(ref, face, { timeout })` changes it for one call (`patches/mineflayer+4.33.0.patch`, `place_block.js`). A value set on the bot before the plugins load is kept. The first finite number among the per-call value, `bot.placeBlockTimeout` and the createBot option is rounded and clamped to 50-60000 ms; with none, 500 is used. So `0` or a negative number can no longer mean "wait forever", and a bad per-call value falls back to the configured one. mineflayer's `onceWithCleanup` leaves its timer running after a success (upstream behaviour), so each placement leaves one harmless pending timer of this length. |

## REID 2.2.2 wire changes (confirmed from the jar)

The lead's section R lists these. net-forge confirmed each one with `javap -c -p` on the class files inside `mods/RoughlyEnoughIDs-2.2.2.jar`, from the pinned 3.3.4 zip. The jar was only extracted to a scratch folder outside the repo; nothing from it was run.

| Class | Change | Where it is handled |
| --- | --- | --- |
| `MixinPacketBuffer`, `MixinPacketUtil` | `writeItemStack`: the `writeShort` calls with ordinal 0 (the `-1` empty marker) and ordinal 1 (the item id) become `writeVarInt`. `readItemStack` reads the id with `readVarInt`. Count (byte), damage (short) and NBT are unchanged. | `slot` override (`src/reid.js`) |
| `MixinSPacketEntityEffect` | `@Inject(TAIL)` on read and write adds `readVarInt`/`writeVarInt` after the vanilla fields. The vanilla effect byte is still sent. | `entity_effect` override with a `reidEffectId` tail. The bridge copies the tail into `effectId`. |
| `MixinSPacketRemoveEntityEffect` | `@Redirect`: `readUnsignedByte` becomes a no-op returning 0, and the id comes from `readInt`. Writes go through `writeInt`. | `remove_entity_effect.effectId` is `i32` |
| `MixinSPacketChunkData` | `isFullChunk` (ordinal 1) is redirected to false in `extractChunkData` and `calculateChunkSize`. A `writeVarIntArray(intBiomeArray)` is injected in its place. | `patches/prismarine-chunk+1.41.0.patch` |
| `network.MessageManager` | `newSimpleChannel("jeid")`. Discriminators: 0 BiomeChunkChange (VarInt chunkX, VarInt chunkZ, VarInt array), 1 BiomePositionChange (VarInt x, z, biomeId), 2 BiomeAreaChange (VarInt x, z, radius, biomeId). All are client-side handlers; no reply. | `decodeJeid` (`src/channels.js`) |

These still need a real capture to confirm them on the wire (G1 Run B).

## Registry extension (brief item 4)

After the last RegistryData, `initBot` calls `extendRegistry(bot.registry, snapshot)` (`src/registry-extension.js`). It then sets `bot.forge.registryReport` (`{added, rebound, total}` per kind) and emits `forge_registry`. This is the shared-registry contract of ADR 0003 decision 4:

- **Blocks, items, entities and biomes** get the synced ids.
  - Vanilla entries keep minecraft-data's object and unprefixed name (`stone`). A vanilla block, item or biome the server moved to another id gets a copy at the new id, and its old slot is freed. Every such rebind is in `registryReport.rebinds` and logged as `registry rebind: <kind> <name> <old> -> <new>`; RotN 3.3.4 has none.
  - **1.12 names of vanilla entries are aliased, not replaced.** minecraft-data spells some vanilla entries the 1.13 way. In RotN 3.3.4 that is 2 blocks (`minecraft:silver_shulker_box` 227, `minecraft:silver_glazed_terracotta` 243) and 45 biomes (`minecraft:beaches` 16, `minecraft:void` 127, `minecraft:mutated_mesa` 165, ...). Such an entry keeps minecraft-data's data at its id (as a copy, with `registryName` set to the 1.12 name), and both the 1.12 name and minecraft-data's name resolve to it in `*ByName` (`registryReport.aliases`). The 4 vanilla items minecraft-data has no entry for (`air`, `portal`, `end_portal`, `end_gateway`) get defaults under their unprefixed name. A vanilla mob under its 1.12 name is found by minecraft-data's `internalId` (EntityList id). `forge.modded` is set only for names outside `minecraft:`.
  - **Entities are never rebound.** Forge's `minecraft:entities` holds EntityList ids (item 1, xp_orb 2, arrow 10, silverfish 60), but 1.12's `spawn_entity` uses *object* ids (item 2, arrow 60), which is what minecraft-data's `entities` map holds. Rebinding would make dropped items `xp_orb` and arrows `silverfish`. So vanilla entity entries are left alone, modded entities are added only into free ids, and `registry.entitiesByForgeId` maps every synced EntityList id to its entry.
  - Modded entries are named by their **full registry name** (`pyrotech:rock`), with `registryName` and `forge: { modded: true, propertiesKnown }`.
- **Block states** are `id << 4 | meta`, so `blocksByStateId` holds 16 states per block. `bot.blockAt()`, `Block.fromStateId()` and `new Item(id)` therefore return modded names.
- **Defaults without rotn-data's properties:**
  - A block is a solid full cube (`boundingBox: 'block'`, so the bot never falls through a modded floor), diggable, with a conservative hardness of 1.5 (stone's), so `digTime` is finite and above 0, and no drops.
  - An item stacks to 64. An entity is a `mob`. A biome is a neutral overworld biome.
- **Properties.** `extendRegistry(registry, snapshot, { properties: { blocks: { 'pyrotech:rock': {...} } } })` fills in or overrides fields, keyed by full registry name; vanilla names use `minecraft:stone`. rotn-data's dump (ADR 0004) is meant to feed this. Properties cannot rename an entry.
- **Properties after the extension** (rotn-data's request 2). `applyProperties(registry, properties)` applies rotn-data's properties to an already-extended `bot.registry`, keyed by full registry name, so `harvestTools` can use its item ids. It builds one old-to-new map per kind and swaps in a single pass over every map that can hold an entry (id map, array, all `*ByName` keys including aliases, `blocksByStateId`, `entitiesByForgeId`, and the collision-shape table when shapes change). It returns `{ applied, missing }`.
  - Properties never change `id`, `name`, `registryName`, `forge`, `minStateId`, `maxStateId` or `defaultState`; those keys are stripped. Properties under two names of one entry merge.
  - It **refuses a registry `extendRegistry` never touched**, whose maps would still be minecraft-data's process-wide objects.
- **Mindcraft's name helpers** (rotn-data's request 4). `initBot` sets `mcdata.js`'s `mcdata` to `bot.registry` at login, and again after the extension. `getBlockId`, `getItemName` and the rest therefore know the server's modded names; vanilla names are unchanged.
- **Isolation.** Dummied entries are skipped. Only `bot.registry`'s own maps and its `blockCollisionShapes` are replaced; prismarine-registry copies minecraft-data only shallowly, so the maps are copied first. The process-wide `minecraft-data` object stays vanilla.
- **Shapes.** Each modded block is registered in the copied collision-shape table, so a Block class made later keeps its shapes (prismarine-block resets shapes by name).
- **Not covered:** FML EntitySpawn uses the mod-local entity table (`modId` + `modEntityTypeId`), not `minecraft:entities`; that is brief item 6.
- **Collision shapes, liquids and hazards** (#256 review, #259 review, #269). After the extension, `initBot` calls `applyCollisionShapes(bot.registry, rd.dump.blocks.blocks, { playerCollision })` (`src/collision.js`), with `playerCollision` = rotn-data's `RotnData.playerCollision` for that block and meta, and sets `bot.forge.collision` (its report). It uses `data/collision-overrides-3.3.4.json`, built from the pinned pack by `tools/build-collision-overrides.mjs` (rules in its header; `--check` compares).
  - **Shapes:** each modded block takes, per metadata, what a player collides with: rotn-data's `playerCollision` (the boxes `addCollisionBoxToList` adds for a player, #269), so stairs and cauldrons get several boxes and lily pads their thin box (`stateShapes`, which prismarine-block reads on 1.12 too). Without `playerCollision`, or for a state it has no valid result for, the dumped `collision` (`getCollisionBoundingBox`) is used. A state whose shape depends on its neighbours (`varies`: fences, walls, panes, Dynamic Trees branches) gets one full-width box from the floor to the top of its tallest box, at least 1 high (a fence or wall `[0, 0, 0, 1, 1.5, 1]`, a branch a full cube): a per-state table cannot know the connections. The 26 Dynamic Trees leaves get the half-height box `[0.125, 0, 0.125, 0.875, 0.5, 0.875]` from the data; the overrides tool checks every leaves state against the box the jar and the pack's config select (bytecode in `test/fixtures/dynamictrees-0.13.4/`). A box under 0.1 high (a lily pad) is a carpet to mineflayer-pathfinder: walked onto. A state whose every box has no volume (a Dynamic Trees trunk shell is a point, a Rats tube a plane: their real shape comes from the trunk next to them or a tile entity) is treated like a neighbour-dependent one: a full cube. Shapes that depend on a tile entity (Malisis doors, wells, chutes) are not caught: the dumper reads each state at an empty cell without one. Boxes that reach into the next cell (thick Dynamic Trees trunks up to `[-1, 0, -1, 2, 1, 2]`, mcwbridges bridges, piston heads, `dimstack:portal`) are seen by physics and the pathfinder only from their own cell. Around a thick trunk the next cells hold trunk shells, solid full cubes as the top of the trunk, so the pathfinder keeps out; an overhang into a plain air cell (a bridge deck) is not seen (tested). The report counts the states by source (`states: { player, varies, collision }`).
  - **Walk-through is opt-in** (lead decision, #259). A state a player has no box in (and that does not depend on its neighbours) is walk-through only if the data lists it: reviewed plant classes (vanilla plant bases or plant and vine materials: grass, flowers, saplings, crops, mushrooms, vines), reviewed rock piles, and (lead decision after #279) vanilla rail, sign, torch, button and lever subclasses, with no entity-contact or `addCollisionBoxToList` override. Pressure plates and tripwire never are: they trigger mechanisms and traps. The vanilla contact methods of `BlockButton` (arrows only) and `BlockRailDetector` (minecarts only) are reviewed from the server jar and do not count; a mod class's own contact method does, and so does a mod override of the helpers those call (`checkPressed`, `updatePoweredState`, `findMinecarts`) unless it is reviewed (Better With Mods' detector rails find only minecarts). The rule goes by class chain; the excluded blocks are in the data's `checks.neverWalkThrough`. On 3.3.4 that adds 41 buttons, 25 torches and candles, 4 rails, 2 signs and 1 lever (399 walk-through blocks in all). Per variant where a class harms only some (BOP poison ivy, thorn, tiny cactus, deathbloom, burning blossom). Every other state without a box is a solid full cube. `boundingBox` is per state: a state that differs from its block gets its own copy of the entry in `blocksByStateId` (same id, name and `minStateId`); the block's entry is `'empty'` only when every state is.
  - **Liquids:** modded fluids (`BlockFluidBase`, `BlockLiquid` or `IFluidBlock`) get `liquid: true` and stay solid.
  - **Hazards:** `forge.hazard` is `'trap'` (the contact method, or a mod method it calls, deals damage, adds an effect, sets fire, webs or explodes, read from the bytecode; cactus and magma bases), `'fire'`, `'portal'`, `'web'` (base class or material) or `'lava'` (a fluid with lava material). For skills-rotn's avoid lists. The block entry carries `forge.hazard` when any state is a hazard (then `forge.hazardByMeta` has the per-state kinds), so an avoid list by block id includes `biomesoplenty:plant_0` for its poison ivy; the per-state entries in `blocksByStateId` carry each state's own kind.
  - **Whole-block and partial hazards.** A block entry with `forge.hazardByMeta` is a **partial** hazard: only the states listed there harm, and `forge.hazard` names the first of them. Without `hazardByMeta`, every state of the block harms. `forge.hazardKinds` lists every kind of the block's states. A `hazardByMeta` that covers every state the dump lists, or a block without dump states, is made a whole-block hazard (the safe side). On 3.3.4 the only partial hazards are the reviewed BOP blocks `plant_0`, `plant_1` and `flower_0`. The data never has both `hazard` and `hazardByMeta` on one block (validated).
  - **Lookups** (exported), all keyed by the connected server's block ids:
    - `hazardBlockIds(registry, { kinds })` returns a `Set` of the **whole-block** hazard ids, the set for `Movements.blocksToAvoid`. Partial hazards are left out (by block id they would make the pathfinder avoid all BOP short grass); `includePartial: true` adds them, only on explicit request. `kinds` keeps blocks with any of those kinds.
    - `partialHazardBlockIds(registry, { kinds })` returns the partial ones. Check their states with `stateHazard` (a per-state exclusion, e.g. in a floor or step check).
    - `stateHazard(registry, block)` gives one state's kind or `null` (a Block, `{ type, metadata }` or a state id): BOP short grass is `null`, poison ivy `'trap'`.
    - `liquidBlockIds(registry)` returns the modded fluids (`liquid: true`) for floor checks; vanilla water and lava are found by name.
  - Vanilla blocks are not touched. Blocks without dump data keep their shape (flags still apply). The data is validated and every change planned (the new collision-shape table included) before the registry is touched; if anything fails, modded blocks stay full cubes and a warning is logged.

## Forge's two-pass block-state ids (G2 batch 4)

On a Forge 1.12 server, a block state's network id is not always `id << 4 | getMetaFromState(state)`. This was found in G2 batch 4: the bot read the upper half of every double plant as `minecraft:double_plant 11`, but the server's `testforblock` said 10. Offline decoding of that batch's capture showed the server really sends 11 (state 2811 in chunk (-3,-4)).

**Why.** Forge 14.23.5.2860's `GameData$BlockCallbacks.onAdd` (checked with `javap` on the pinned pack's Forge jar) fills `Block.BLOCK_STATE_IDS` in two passes, and the last put wins:

1. Every valid state gets `id << 4 | getMetaFromState(state)`.
2. For each meta `m` that pass 1 used (Observers excepted), `getStateFromMeta(m)` gets `id << 4 | m` again.

So a state that `getStateFromMeta` returns for several metas ends up with the highest of them.

- **Double plants.** Vanilla `BlockDoublePlant.getStateFromMeta(8..11)` ignores the facing bits and returns the default upper half (SUNFLOWER, NORTH) for all four. That is exactly the state world generation places (`placeAt`), so every generated upper half is sent as meta **11**. Its `getMetaFromState`, which `testforblock` reports, is **10**.
- **A real Forge client** resolves 2811 with `BLOCK_STATE_IDS.getByValue` to that same state, so it sees meta 10.
- **Lossy.** An upper half facing EAST with another variant is also sent as 11. World generation never places one.
- **Unaffected.** Doors (upper 8-11 hinge/powered, lower facing/open), beds (foot 0-3, head 8-15) and `minecraft:tallgrass` (0-2) all round-trip, so their network meta is the server's meta. The two-block tall grass and large fern are `double_plant` variants, so they have the upper-half issue too.

**What the bot does.** It reports the meta a real Forge client would see:
- **The table.** rotn-data's dumper (0.2.0, `state-meta-remap.json`) records the metas where the two differ. Its catalog's `stateMetaRemap().byBlock` is keyed by registry name and maps network meta → client meta: `{ "minecraft:double_plant": { "8": 10, "9": 10, "11": 10 } }`.
- **The map.** After `extendRegistry`, `initBot` calls `attachStateIdRemap(bot.registry, { blocks: loadRotnData(PACK_VERSION).stateMetaRemap().byBlock })` (`src/state-remap.js`). That sets `bot.registry.stateIdRemap`, a `Map` from network state id to client state id, built with the server's synced block ids.
  - **The table is taken literally.** Network meta `m` is client meta `table[m]`, so the map is a pure function, applied exactly once at decode time.
    - Chains and cycles therefore need no special handling. The real 3.3.4 table has permutations, such as `pyrotech:worktable` and `worktable_stone` `0 → 1, 1 → 2, 2 → 0`; 125 of its 506 entries, in 39 blocks, have a target that is itself a source. All of them apply.
    - (Before G2 batch 5's fix, these were wrongly dropped as cycles.)
  - **Only true conflicts are skipped:** one network id given two different client ids. That can happen only when two table names resolve to one synced block (an alias). Such an id is left unmapped and logged.
  - Unknown blocks and bad entries are skipped and logged.
- **Applied once, at decode time only.**
  - `patches/prismarine-chunk+1.41.0.patch` applies the map in `ChunkColumn.load`, to section palettes and global-palette data, treating its input as network data.
  - `patches/mineflayer+4.33.0.patch` applies it in the `block_change` and `multi_block_change` handlers, before `updateBlockState`.
  - **Local writes are never remapped.** `ChunkColumn.setBlockStateId`, `setBlock`, `setBlockType` and `setBlockData`, digging's `_updateBlockState`, the `update_sign` handler's `setBlock` and pathfinder's predictive writes all hold client ids already. Remapping them would apply a cycle twice.
  - `blockAt`, `findBlocks` (which checks palettes first), `blockUpdate` events, `stateId`, `name` and `metadata` therefore all agree, and so do Mindcraft's `world.js` helpers, which read through them.
  - A section palette that held both 2810 and 2811 then holds 2810 twice. That is harmless: reads index the palette, and `setBlock`'s `indexOf` takes the first.
- **Local view only.** A remapped state id (2810) **must never be sent back to the server**, whose own id for that state is 2811. 1.12 clients send positions and items, not block state ids, and nothing in forge-bridge sends one. Any future code that does must send the network id.
- **Too wide (global palette).** A target that does not fit the section's bits per block is left as sent. It is counted in `bot.registry.stateIdRemap.skippedTooWide` (a property on the live `Map`, which grows as chunks load; it is not in the `bot.forge.stateIdRemap` report, which is a snapshot taken at login), and the first one per map is logged with `console.warn`. A same-block target always fits (`2 ** bits` is a multiple of 16), so only a hand-built map that crosses blocks can hit this.
- **Known gap: other server data with block states bypasses the map.** Only chunk data, `block_change` and `multi_block_change` are remapped. Anything else the server sends that names a block state is used as sent. Examples: falling-block `spawn_entity` object data, `world_event` 2001 (block break) data, block particle arguments, and mod plugin-channel payloads. Stock mineflayer reads none of them as block states today. Vanilla 1.12 builds the first three with `Block.getStateId` (`id + (meta << 12)`, meta from `getMetaFromState`), so they may not need the map at all, but this has not been checked with `javap`. Code that starts reading them must check before it relies on them.
- **No table** (a dump made before dumper 0.2.0), or a block not in it: state ids are used as sent.
- **Report.** `bot.forge.stateIdRemap` holds `{ tableBlocks, blocks, unknownBlocks, invalid, conflicts, size }`, built once at login. The too-wide count is not in it; read `bot.registry.stateIdRemap.skippedTooWide`.
- **Login line.** At login on a Forge connection, `initBot` logs one line with the counts: `state-id remap active: applied 3 state ids in 1 of the table's 1 blocks; conflicts 0 skipped`, or `state-id remap inactive: <reason>`.

## FML EntitySpawn into `bot.entities` (brief item 6)

Forge spawns most mod entities with an FML message (`FML` channel, disc 2), not a vanilla spawn packet, so stock mineflayer never sees them. `initBot` calls `attachFmlEntities(bot, bridge, { modEntityTable })` (`src/fml-entities.js`), with the table from rotn-data (below):

- **Spawn.** Each decoded EntitySpawn becomes a mineflayer entity in `bot.entities[entityId]`, as mineflayer's `spawn_entity_living` would make it: uuid, position, yaw, pitch, headYaw, velocity (thrown entities), and metadata by key. Then `entitySpawn` is emitted.
- **Tracking.** Later vanilla packets for that entity id (moves, teleports, metadata, `entity_destroy`) go through mineflayer's own `fetchEntity`, so it is tracked and removed like any other entity.
- **Name.** The message has the mod id and a *mod-local* type id (`EntityRegistry.registerModEntity`'s id), which RegistryData does not map.
  - With rotn-data's table (`{ [modId]: { [modEntityTypeId]: 'modid:name' } }`, passed as `modEntityTable`), the entity gets its registry name, and `displayName`, size and category come from `bot.registry.entitiesByName` (PR #25).
  - **From rotn-data.** `initBot` builds the table with `fmlEntityTable({ modEntityTable, entityByModId })`, from rotn-data's catalog API (never its files). Each entry is `{ name, displayName }`; a living entity (`kinds` has `living`) also gets `type` and `category` from rotn-data's `hostile`: `hostile` / `Hostile mobs`, or `passive` / `Passive mobs`. These are the 1.13+ types Mindcraft's `isHostile` tells apart; `mob` would make every animal hostile. A non-living entity gets no type (rule below).
  - **Placeholder.** An id the dump lacks (or no table, if rotn-data fails to load) gives `<modId>:entity_<n>`, with `entity.forge.nameKnown: false`.
  - **No table: `initBot` refuses to start (#555).** With the bridge not `off`, `initBot` calls `requireRotnData` (`src/rotn-data-required.js`) before anything else. If `loadRotnData(PACK_VERSION)` throws, or the mod entity table throws or is empty, it writes exit reason `{ category: 'rotn-data', exitCode: 3 }` and throws an error with `exitCode: 3`, so `init_agent.js` exits 3 and the unit never restarts it.
    - The message says why: without rotn-data the bot would treat every living modded entity as hostile (NPCs such as ToroQuest guards and villagers included) and would misread blocks.
    - rotn-data is committed data, so this is a broken checkout or deploy, the same on every start.
    - The optional tables (entity-metadata serializers, block-state remap, collision shapes) still only warn.
    - With `FORGE_BRIDGE=off`, rotn-data is not loaded and nothing changes.
  - A table value can also be an object, `{ name, displayName?, type?, category?, width?, height? }`. **The table must supply `type` explicitly** for an entity to be a `mob` (or anything else): `category` alone only sets `entity.kind`.
- **Type.** A known entity is never `mob` by default, because Mindcraft's `isHostile` treats every `mob` as hostile, and FML also spawns projectiles, vehicles and decorations. The type is, in order:
  1. the table's `type` when given;
  2. `projectile` for a thrown entity (`throwerId != 0`);
  3. `mob` for an entity the table does not know whose spawn metadata looks living (`looksLiving`, below);
  4. `other`.
  - Hostility of known entities belongs to rotn-data's table and skills-rotn.
  - **Unknown but living (#550 review).** Without this, an unknown modded hostile would be `other` and ignored. That happens when rotn-data fails to load, or when the server has an id the dump lacks. As `mob`, `isHostile` (skills-rotn's `threatFor` fallback) sees it. `kind` stays `unknown` and `forge.nameKnown` false.
  - **`looksLiving(metadata)`** is true when the spawn metadata has 1.12 `EntityLivingBase`'s first own entries (`LIVING_METADATA`): key 6 with serializer 0 (a byte, hand states) and key 7 with serializer 2 (a float, health). The serializer ids are pinned by a test from a captured vanilla zombie spawn. In the BC probe 3 capture it agreed with rotn-data's `living` fact for all 22 FML-spawned entity types (20 living, 2 not). Without metadata (`metadataError`) it is false.
  - **Logged once.** `attachFmlEntities` logs each unknown `modId#typeId` once, with the placeholder name, whether it looks living, and the type given. Its `unknown` getter lists those keys.
- **Size.** `width` and `height` come from the table, or from `bot.registry` when rotn-data's properties are in. Without them they are prismarine-entity's defaults, **0 × 0**, which pvp aim and collision checks should treat as unknown.
- **Debug info.** `entity.forge` has `{ modId, modEntityTypeId, nameKnown, throwerId, metadataError }`.
- **Safety.** A message that cannot be applied is logged and leaves no half-made entity behind.

## Mod entity-metadata serializers

Vanilla 1.12 defines entity-metadata serializer ids 0-13. A protodef switch cannot skip an unknown type, so a packet using one is dropped as a PartialReadError (G1: a player's AquaAcrobatics pose, key 17). `reid.js` adds the mod ones to `entityMetadataItem`, for nmp's protocol and for the FML EntitySpawn reader alike:

- **Formats.** `METADATA_SERIALIZER_TYPES` holds each mod serializer's wire format. Each one comes from `javap` on the `write()` and `read()` of the class that rotn-data's dump names for it (`METADATA_SERIALIZER_CLASSES`), in the pinned pack:

  | Id | Serializer | Class (dump) | Wire format |
  | --- | --- | --- | --- |
  | 14 | `aquaacrobatics:pose` | `PoseSerializer$1` | VarInt enum |
  | 15 | `base:resource_location` | `ResourceLocationDataSerializer` | two strings (namespace, path) |
  | 16 | `mowziesmobs:optional_trade` | `ServerProxy$1` | slot; then, unless empty, a slot and an int |
  | 17 | `charset:quaternion` | `DataSerializersCharset$1` | four floats, **w, x, y, z** |
  | 18 | `requious:spark_effect` | `ExtraSerializers$1` | int (enum ordinal) |
  | 256 | `doggytalents:talent_level_list` | `TalentListSerializer` | an int count of (string, byte) |
  | 257 | `doggytalents:optional_text_component` | `OptionalTextComponentSerializer` | an optional string |

- **Ids.** Mods that call vanilla `DataSerializers.registerSerializer` get ids 14, 15, ... in call order. Forge-registry serializers start at 256 and are synced by name.
- **From the dump.** `initBot` passes `metadataSerializersFromDump(loadRotnData(PACK_VERSION).serializers()).map` as the bridge option `metadataSerializers`. That covers every id above. A mod class with no known format is logged, and if rotn-data fails to load, the bridge falls back to the defaults.
- **Defaults** (`rotnMetadataSerializers(modList)`), the ids the bridge assumes without the dump:
  - 14 = `aquaacrobatics:pose`, **confirmed by rotn-data's dump**. G1 had inferred it by fit. Its player packet has a one-byte value under type 14 that ends exactly at the next key; only the VarInt among the five candidates fits.
  - 256 and 257 = the DoggyTalents pair (Batch A's synced registry).
  - Ids 15-18 are vanilla-registry ids in mod call order, so they come only from the dump.
- **Check.** The protocol is compiled before RegistryData arrives. So after it, the bridge compares the >= 256 ids with the synced `minecraft:dataserializers` and logs (and captures) any mismatch.

## Movement guard (G2 batch 7)

In G2 batch 7, the server kicked the items session about 2 s after join with `multiplayer.disconnect.invalid_player_movement`. Forge 1.12.2's `NetHandlerPlayServer.processPlayer` sends that for a client movement packet with a non-finite x, y, z, yaw or pitch, or with |x|, |y| or |z| above 3.0E7. `vehicle_move` gets the same check (`invalid_vehicle_movement`). Rotation range is not checked.

- **The failure mode** (reproduced offline). mineflayer sends `bot.entity` as it is. One non-finite input into the bot's own motion, such as a NaN explosion knockback, makes it send `position x NaN`. After that the state stays poisoned, and physics stops ticking because `blockAt(NaN)` is null.
- **The trigger in batch 7 is not known.** That capture recorded neither the server's movement inputs nor the bot's movement packets. The one difference from the control session is that the server set the bot's on-fire flag 10 ms before the kick.
- **`src/movement-guard.js`.** `initBot` attaches it on every connection, under the movement throttle, so merged packets are checked too. It works in four layers:
  1. **Inputs.** These are fixed before mineflayer's handlers see the packet:
     - A server `position` packet with a non-finite field keeps the current value (relative 0).
     - The bot's own `entity_teleport` (doubles on 1.12; mineflayer sets the bot's position from it) keeps the current value for a non-finite or out-of-range coordinate.
     - A non-finite explosion knockback is used as 0.
     - Velocity, relative moves and angles are integers or bytes on the wire, so they are only traced.
  2. **State.** Every physics tick, and every 250 ms while physics is stalled, a non-finite or out-of-range position, velocity, yaw or pitch is restored.
     - The source is the last good state, recorded only after the server has placed the bot (mineflayer's first `forcedMove`), so prismarine-entity's (0, 0, 0) placeholder is never used.
     - Before there is a good state, the source is the server's last absolute position (`position` with no relative x/y/z flags, or the bot's own `entity_teleport`).
     - With neither, the position is left as it is. Movement packets are held back (dropped, logged once as "no good position yet") until the server sends an absolute position. mineflayer sends no movement before the first `position` packet anyway.
  3. **Wire.** A movement packet the server would kick for is never written. It is dropped, the state is repaired, and the next tick sends a good packet.
  4. **Trace.** A ring of the last 80 movement inputs and outputs: server `position`, `explosion`, the bot's own velocity, teleports, mounts and on-fire flag, `update_health`, `abilities`, and every movement packet the bot sends. It is written once to the capture as a `movement_trace` event, at the first guard event or at a movement kick.
- **Logging.** Each kind of event is logged once (`[forge-bridge] movement guard: ...`). Counts are in `bot.forge.movementGuard`: `{ droppedPackets, repairedStates, sanitizedInputs, movementKicks, first }`.
- **If it fires on the test server**, the driver log has the line, and the capture's `movement_trace` names the input that caused it.

## Mod GUIs over vanilla containers: the RotN crafting table (skills-rotn Request 2)

In RotN 3.3.4, `minecraft:crafting_table` is FastWorkbench 1.7.4's block: Run A's RegistryData overrides the block and the item with `fastbench`. That block does not open with vanilla `open_window`.

- **What the server does** (`javap` on the pinned pack's jars):
  - `BlockFastBench.onBlockActivated` calls `player.openGui(FastBench, 0, world, x, y, z)`.
  - Forge's `FMLNetworkHandler.openGui` writes the FML OpenGui message (i32 window id, mod id, i32 gui id, x, y, z), then `addListener`, which sends `window_items`.
  - The container, `ContainerFastBench`, extends `ContainerWorkbench`: result 0, grid 1-9, player inventory 10-45. Clicks go through vanilla `processClickWindow`.
- **Without a fix**, mineflayer never sees a window. `bot.craft(recipe, n, table)` fails with "Event windowOpen did not fire within timeout of 20000ms".
- **`src/mod-guis.js`.** For an OpenGui listed in `MOD_GUI_WINDOWS` (only `fastbench:0` today), the bridge emits the `open_window` that a vanilla server would send (`minecraft:crafting_table`, title `container.crafting`). It is emitted while OpenGui is decoded, so it comes before the `window_items` that follows. mineflayer then opens the window as usual.
  - Any other OpenGui is logged once per message and ignored. Examples: `craftingcraft:portable_crafting_table`, and any mod machine.
  - Counts are in `bridge.stats.openGuis` and `bridge.stats.modWindows`. Each synthetic window is captured as a `mod_window` event.
- **The result slot.** FastWorkbench sends the result slot (`set_slot` 0) only when the recipe or the result changes, plus an int recipe id on its `fastbench` channel, which needs no reply. mineflayer's `craft` sets slot 0 from `recipe.result` before it clicks, so this does not matter for it.
- **Tests:**
  - `test/mod-guis.test.js`: a golden OpenGui vector, the mapping, the order before `window_items`, and the unknown-GUI path.
  - `test/craft-e2e.test.js`: `initBot` crafts the crude axe, Crafting Tools and the crafting table in the 2x2 grid, then a stone pickaxe at the FastWorkbench table. It also places cobblestone and eats bread, all against `test/fake-containers.js`, a model of the server code above. That is a model, not a server; the live probe is the proof.
  - Captured by default now: `transaction`, `close_window` and `block_change` (S2C), and `transaction`, `close_window`, `block_place` and `use_item` (C2S), with `window_click` raised to 300.

## Better Combat's attack (G4 soak 7, rotn-data #518)

**The problem.** On RotN 3.3.4 a vanilla `use_entity` ATTACK (mineflayer `bot.attack`, mineflayer-pvp) deals full damage only on the first hit per mob. Better Combat's `AttackEntityEvent` handler sets the target's `hurtResistantTime` to 20 on every vanilla player attack, so later hits deal only the amount above `lastDamage`. Better Combat's own `PacketMainhandAttack` hits in full every time.

**The fix: `src/bettercombat.js`.**
- `initBot` installs it. It replaces `bot.attack` and keeps the original as `bot.attackVanilla`.
- It is used only when **all** of these hold:
  - `settings.bc_attack` is true, or `FORGE_BC_ATTACK=on`. It is off by default until the test-server run passes.
  - The server's mod list has `bettercombat`.
  - The server's REGISTER lists the `bettercombat` channel.
- Otherwise the attack is vanilla. One line at spawn says which.

**Facts, from `javap` on the pinned zip:**
- **The server accepts it.** Forge's `NetworkDispatcher.handleServerSideCustomPacket` accepts a C2S payload on any channel in the server's own `NetworkRegistry`; the client's REGISTER is not consulted. Better Combat registers `bettercombat` there.
  - We echo the server's REGISTER anyway; G1 Run A's REGISTER carries `bettercombat` both ways.
- **Bytes:** discriminator `5`, a boolean, then the entity id as a VarInt of at most 4 bytes. Entity 500 is `05 01 f4 03`; a swing at nothing is `05 00`.
- **The server handler** checks no reach and no cooldown. It halves the player's horizontal motion on the ground (`"Intertia on Attack"=0.5`).
  - A decode failure would be logged as `FMLIndexedMessageCodec exception caught`.
- **Pacing, as Better Combat's client does it:**
  - The cooldown is `max(8, (int)(20 / attackSpeed + 0.5))` ticks.
  - The attack speed is the player's attribute from `entity_update_attributes`, which includes Material Changer's values. Then come the config's sword tweaks: stone sword -0.1, wooden and golden swords +0.2.
  - An empty hand and non-weapons use 1.5 (13 ticks). An item not recognised by name gets the slower of the two cooldowns.
  - The cooldown restarts on every swing and when the held item changes. A durability change is not an item change.
  - Examples: stone sword 13 ticks, stone axe (0.4) 50, crude axe (0.9) 22.
  - The clock is `performance.now()` (monotonic), so a wall-clock (NTP) step cannot send a hit early.
- **Weapons by name:** Better Combat matches its class whitelist (`ItemSword`, `ItemTool`, `ItemHoe`) with `Class.isInstance`, so subclasses count. The client cannot see classes, so names ending in sword, axe, pickaxe, shovel, spade or hoe count as weapons. Pyrotech's crude tools are weapons by class too (javap on `pyrotech-1.12.2-1.5.25.jar` and the vanilla server jar, mapped with Forge's `deobfuscation_data`): `ItemCrudeAxe` (`crude_axe`) < `ItemAxeBase` < `ItemAxe` (`agy`) < `ItemTool` (`ahq`). So `pyrotech:crude_axe` has the 4.0 reach. One name is excluded: Earthworks' `tool_hand_axe` is a plain `Item`, so a Better Combat non-weapon with the 3.5 reach (rotn-data `weapons.json`, `bcWeapon: false`). Of the pack's 1150 weapons, 875 Better Combat weapons have names this rule does not recognise; they get the non-weapon reach (3.5) and the slower cooldown, which is never more than a client could do.

**`bot.attack(target, swing = true)` returns a promise of `{ sent, path, waitedMs, reason? }`:**
- **Wire order:** `arm_animation` (main hand) then the `bettercombat` payload, and never `use_entity` as well.
- **Waiting:** a call before the cooldown is up waits. A newer call replaces a waiting one; the replaced call resolves `{ sent: false, reason: 'replaced' }`.
- **Gone:** a waiting call whose target is gone when its cooldown is up (`isValid === false`, or no longer in `bot.entities`) sends nothing and resolves `{ sent: false, reason: 'gone' }`. It is not a miss.
- **Cancel:** `bot.forge.cancelAttack(reason)` ends a call waiting for its cooldown at once: it sends nothing (no swing, no payload) and resolves `{ sent: false, path: null, waitedMs, reason }` (default reason `'cancelled'`). It returns `true` if a call was waiting, and is a no-op (`false`) otherwise. It is not a miss. Skills call it on an interrupt, so no hit goes out up to one cooldown (2.5 s with a stone axe) later.
- **Out of reach or sight sends nothing** while Better Combat's path is active. No `use_entity` goes out instead. The check runs at the call and again when a wait ends:
  - a target beyond Better Combat's reach, or one without a position, resolves `{ sent: false, reason: 'reach' }`. The reach is 4.0 for weapons and 3.5 for an empty hand or a non-weapon, from the eye to the nearest point of the hitbox;
  - a target not in sight (a world raycast) resolves `{ sent: false, reason: 'sight' }`.
- **An unknown attack speed** (no attribute from the server) still sends Better Combat's packet, paced at 50 ticks (`UNKNOWN_SPEED_TICKS`): the pack's slowest main-hand speed, 0.4 (rotn-data `weapons.json`).
- **Vanilla fallback, only with `bc_attack` on and either the server lacking the mod or the channel, or the self-check tripped:**
  - the vanilla attack (`use_entity`, then the swing), paced by the same cooldown;
  - it waits, is replaced, gone and cancelled like Better Combat's path, and its swing restarts the cooldown;
  - there is no reach check of our own on this path: the server judges it, as for a client without the mod.
- **Setting off:** the vanilla attack at once, unpaced, exactly as mineflayer sends it.
- **Self-check:** after 5 hits in a row with no `entityHurt`, no `entityDead` and no drop in the target's health (`entity.health`, else 1.12 metadata 7, compared with its value at the hit) within 500 ms, it goes back to vanilla for the connection and logs one line. A hit target that leaves the bot's view (`entityGone`) within the 500 ms is neither a hit nor a miss.

**For skills:** `bot.forge.attackCooldownTicks()` gives the ticks the held item is paced at (Better Combat's, or 50 when the speed is unknown; never null). `bot.forge.cancelAttack(reason)` drops a waiting hit. `bot.forge.bcAttack.stats` has the counts.

## mineflayer-collectblock: bounded pickup and cancel (soak 9)

`patches/mineflayer-collectblock+1.6.0.patch` (lead-assigned to net-forge) changes `lib/CollectBlock.js`. In soak 9 a `!craftRecipe` never ended: the craft had finished, but the table pickup in its `finally` sat in collectblock's wait for the dropped item, and Mindcraft's stop could not end it.

- **The pickup wait is bounded.** After a dig, collectblock walks to the dropped item and waits for it to go. That wait used to end only on the item's `entityGone`, with no limit, and `pathfinder.stop()` could not end it. It now also ends when:
  - the item turns invalid (`isValid === false`);
  - the item is no longer in `bot.entities` (or another object holds its id);
  - `pickupTimeout` ms have passed since the walk ended (default 5000; `bot.collectBlock.pickupTimeout`, or `collect(target, { pickupTimeout })`);
  - `cancelTask()` is called.
- **Each end has a reason:** `gone`, `invalid`, `timeout` or `cancelled`.
  - It goes in `bot.collectBlock.lastPickup` (`{ entityId, reason, ms }`) and in a `collectBlock_pickupEnded` event (`{ entity, reason, ms }`).
  - After a timeout, the item is given up and the collect goes on. After a cancel, the collect ends quietly, as a PathStopped did before.
- **`cancelTask()` is bounded and shares one wait.**
  - Calls made while a cancel is pending share one wait. Mindcraft's stop loop calls it every 300 ms, and `events.once` used to add a `collectBlock_finished` and an `error` listener on each call: the soak 9 MaxListenersExceededWarning lines.
  - It wakes the running collect, whose pickup wait ends at once, and stops the pathfinder once per cancel.
  - It waits at most `cancelTimeout` ms (default 5000; `bot.collectBlock.cancelTimeout`). Then it clears the targets, emits `collectBlock_cancelTimeout`, and resolves `'timeout'`, so a following `collect` is not blocked by a stuck one. Otherwise it resolves `'finished'`.
- **Also fixed:** a walk that fails (NoPath, PathStopped) no longer leaves the pickup's `entityGone` listener behind.
- **A collect given up by the cancel timeout stays out of the way (#570 review).** Its stuck walk can end later. Such an abandoned run:
  - does not dig;
  - reports no pickup;
  - neither clears the targets nor emits `collectBlock_finished`.

  Before, it cleared the next collect's targets, so a cancel saw nothing to stop. Only the current, not abandoned run clears the targets and says it finished.
- **Known edges (#573 review), harmless for Mindcraft:**
  - **An `append: true` collect started while a cancel is pending** gets a new run. The collect being cancelled is then no longer the current run, so its end does not resolve the cancel: the cancel waits until the appended collect finishes or its full `cancelTimeout` runs out, and on the timeout it clears the targets, the appended collect's included. Mindcraft never appends.
  - **An abandoned run caught mid-dig** (the cancel timed out while its dig or drop wait ran) can still add its block's drop to the targets, which the next collect shares, so the next collect may pick that item up too.
- **Unchanged:** a block's dig and the drop wait; a collect with nothing to cancel; the callback form of `cancelTask`.

## Dig time by the Forge rule (#593 review)

mineflayer's `bot.dig` waits `block.digTime(heldItemType, …)` and then sends STOP_DESTROY. prismarine-block computes that time from minecraft-data's vanilla tables (`registry.materials[material][itemId]` for the speed, `block.harvestTools` for the harvest check). No modded tool is in them, so every modded tool dug at hand speed: a `pyrotech:flint_pickaxe` on stone waited 7.5 s, where the server takes 0.6 s. Pathfinder's dig costs, `bestHarvestTool` and mineflayer-tool's `equipForBlock` read the same `digTime`.

**The server (Forge 1.12.2):** read from the vanilla bytecode with Forge 14.23.5.2860's binpatches applied; the full plan is filed as `docs/research/forge-dig-time.md`.
- Progress = break speed × (ticks since START + 1).
  - A STOP at progress ≥ 0.7 breaks the block.
  - An earlier STOP becomes the one "delayed destroy", which the server finishes at progress 1.0, at its own speed. A second early STOP while one is pending is ignored.
  - After a STOP that leaves the block standing, the server sends the real block back at once.
- mineflayer does not wait for the server: it predicts air and resolves `dig()`. So the bot must wait the server's time. Up to 30% short still breaks at the STOP; shorter, `dig()` returns while the block is still there.
- Break speed is `digSpeed / hardness / (canHarvestBlock ? 30 : 100)`.
  - `digSpeed` is the tool's speed when one of its tool classes is the block's harvest tool, else 1. Then come efficiency, haste, fatigue, water, ÷5 off the ground, and Forge's `BreakSpeed` event.
  - A cancelled event gives speed 0: the block never breaks.
- **Tool Progression** (`prevent_block_destruction=true` on this pack) cancels that event when the block names a harvest tool and the main hand has no level in that class, or a level below the block's.

**`src/dig-time.js`:**
- **`forgeDigTime(state, tool, opts)`**, per block state from the dump:
  - hardness < 0 → `Infinity`;
  - a tool required and a harvest tool named: the tool's level in that class must be ≥ the harvest level, else `Infinity` (Tool Progression);
  - a tool required and no harvest tool named (web): the item's vanilla harvest check, ×100 when it fails;
  - speed: the tool's `speed[harvestTool]` when it has that class; for an item with no tool classes (swords, shears, non-tools), prismarine's vanilla material speed; otherwise 1;
  - then prismarine's modifiers, rounded up to whole ticks of 50 ms, as prismarine does.
- **`dumpDigSources(rd, registry)`** gives `stateOf(block)` (rotn-data's `getBlock`, the state for the block's metadata) and `toolOf(itemType)` (`getItem`'s `toolClasses` and `speed`).
  - A dumped hardness 0 counts only when rotn-data lists it as real, when minecraft-data's vanilla value is 0 too, or for a modded block that is not solid. Most dumped zeros of solid blocks are misreads (sponge, `stone_slab2`), and a wrong 0 would send STOP at once.
- **`attachDigTime(bot, sources)`**, called by `initBot` after the collision shapes (`bot.forge.digTime` is its report):
  - On the first loaded column it replaces `digTime` on the `Block` class this bot's world builds (prismarine-chunk's, made for `bot.registry`). That reaches `bot.dig`/`bot.digTime`, pathfinder and mineflayer-tool.
  - It changes no registry map, minecraft-data, or any other `Block` class.
  - A block the dump does not know (no state, no believable hardness) keeps prismarine's own time and is logged once.
  - On failure `initBot` only warns, and the vanilla times stay.

**What changes for callers:**
- Digs with real tools are 5–12× faster.
- Pathfinder and `bestHarvestTool` pick modded tools.
- A block Tool Progression keeps from the held tool is `Infinity`:
  - `bot.dig` throws `dig time for … is Infinity` at once (no packet is sent);
  - pathfinder's cost for breaking it is `Infinity`, so the move is dropped.
- `block.canHarvest` is unchanged (prismarine's vanilla harvest check).

**Who reaches it (`src/agent`, as of #595):**
- **`bot.dig` directly** (`skills.js`): `collectBlock`, `takeBackByHand`, `digDownThroughLeaves`, `breakLeafFromGround`, `fellTree`, `breakBlockAt`, `forageOne`. `takeBackByHand` (~2117) is only used through `AXE_CHOP_OPS.takeBack` (`sticksByAxe`, `sticksFromPlanks`).
- **Through `pit.js` `digWithin`:**
  - `night_routine.js` ~562 `digExitCell`;
  - `escape.js` ~174 `digCell`;
  - `walk_exit.js` ~180 `stairOut`;
  - `burrow.js` ~241 `takeBurrowStep`;
  - `pit.js` ~205 `digPit`.

  Those that pass the dump rule as `equip` (`burrow.digEquip`) already refuse what Tool Progression refuses.
- **Through `skills.breakBlockAt`:**
  - `modes.js` ~339 (`self_preservation`: sand or gravel at the head in the shelter);
  - `pit.js` ~295/~298 `pitOut`;
  - `shelter.js` `clearSpace` (~624), `buildShelter` (~845) and `backAway` (~998);
  - `npc/build_goal.js` ~55;
  - in `skills.js`: `pickUpFurnaceAt`, `placeBlock`, `tillAndSow`, `digDown`.
- **`bot.digTime`:** `pit.js` `digBudget` and `progress.js` `actionProgress` (their time limits follow the real dig). `walk_exit.js` `toolDigMs` uses `block.digTime` only as its fallback.
- **Pathfinder dig costs:** every Movements whose `canDig` stays true, `escape.js` `escapeMovements` included. mineflayer-collectblock's `mineBlock` and mineflayer-tool's `equipForBlock` rank tools by `digTime`. In `equipForBlock`'s `a - b` sort, two `Infinity` times give `NaN`, which only reorders tools that cannot dig the block anyway.

**Known limits:**
- **Mod `BreakSpeed` hooks other than Tool Progression are not modelled.** BWM `HCStrata` and `HCStumping`, and Quark "Axes break leaves", are off on this pack. Better With Addons and Inspirations were not decoded. The rest act through enchantments, potion effects, Carry On, or other dimensions.
- **Blocks whose hardness depends on the world** have one value per state in the dump.
- **A tool on a block whose harvest tool it lacks digs at speed 1**, even where vanilla 1.12 gives its speed by material (an axe on a noteblock or jukebox: wood material, no harvest tool named). That is slower than the server, which is safe.
- **A server below about 14 TPS** makes a correct estimate too short for the 0.7 rule.
- **Tool Progression levels are as dumped.** rotn-data confirmed the dumped levels after #595, `redstone_ore` included. A wrong dumped level would make the rule say `Infinity` for a tool that can break the block.
- **Later option, not done:** a mineflayer patch so `dig()` resolves when the server sends air (with a time limit) instead of on its local air prediction. It would cover lag and unmodelled hooks, but it changes when `dig()` resolves or fails, for collectblock and skills alike.

## Soak 14: effects after a respawn, and attack counts

**Effects are dropped on every respawn packet** (`patches/mineflayer`, `lib/plugins/entities.js`).
- mineflayer kept `bot.entity.effects` across a respawn. The vanilla client starts a new player entity there, which has no effects, and the server sends no `remove_entity_effect` for those of the entity that died.
- In soak 14 both starvation deaths (food 0) left Hunger Overhaul's Mining Fatigue IV behind (`addLowHungerMiningSlowdown`, difficulty normal: IV at food 1 or less, III at 2, II at 3, I at 4). Every later `bot.digTime` read it: dirt by hand took 926 s instead of 750 ms, so digs hung until a caller's limit (the 90 s per-block limit, 0 dirt piles in 480 s; a hole shelter's 10-minute action timeout).
- The patch empties the map on the `respawn` packet and emits `entityEffectEnd` for each effect. Effects still active after a dimension change are sent again after the respawn packet, so they are kept: Forge 14.23.5.2860's `PlayerList.transferPlayerToDimension` (the `ITeleporter` overload, `javap` on the binpatched class) sends `SPacketRespawn` at bytecode 41–72, then one `SPacketEntityEffect` per active effect at 177–226. A death's `recreatePlayerEntity` sends none, since the new player has no effects. Fatigue the bot really has (low food while alive) still counts.
- `initBot` logs what a respawn dropped, once per respawn with any: `[forge-bridge] respawn: dropped stale effects MiningFatigue:3 Slowness:1 (effect:amplifier; ...)` (`src/respawn-effects.js`, from the patch's `respawnEffectsCleared` event).

**Attack counts in the journal** (`src/attack-counts.js`, wired in `initBot`). The Better Combat wrapper's counts were in memory only, and the per-packet record needs `FORGE_CAPTURE`, so soak 14 could not show whether an attack went out before death 1. Now one numbers-only line:
- `[forge-bridge] attacks (<why>): written bettercombat N, use_entity N; calls bettercombat N, vanilla N, waits N, replaced N, gone N, cancelled N, reach N, sight N, misses N`
- **written** are the attack packets written to the connection (counted at `client.write`, so a write on a connection that has already ended counts too): every `bettercombat` payload (only the main-hand attack is sent on it) and `use_entity` with mouse 1 (an attack; interactions are not counted), counted on `bot._client.write`. **calls** are `bot.forge.bcAttack.stats`.
- **When:** once a minute if the numbers changed since the last line, at every death, and at the end of the connection (a stop or a kick), zeros included.
- **At the first spawn** one line says the counter is on: `[forge-bridge] attack counts: on (...)`.

**Targets and callers** (soak 16 death 2: the hit that provoked a hen could not be attributed). The line ends with what was sent since the last line:
- `...; targets animania:hen_rhode_island_red#1234 x2 (attackEntity skills.js:1023 via mineflayer-pvp), zombie#77 x1 (defendSelf skills.js:1143 via mineflayer-pvp), zombie#80 x1 (no caller: mineflayer); replaced attackEntity skills.js:1023 via mineflayer-pvp -> animania:hog_old_spot#90 by defendSelf skills.js:1143 via mineflayer-pvp -> zombie#77`
- **targets:** each attack packet's entity (the Better Combat payload's id, or `use_entity`'s `target`), as `name#id` from `bot.entities` when the packet is written (`?#id` when the bot does not know it), counted, with its caller. `targets -` when none.
- **The caller** (`src/attack-caller.js`, `callerOf`) is one of:
  - the first two stack frames, innermost first, as `function file:line` (file names only), that are not forge-bridge's own `src`, mineflayer's or node's, and not a known pass-through wrapper of `bot.attack` above the bridge (`ATTACK_WRAPPERS`: #652's guard `guarded` in `hands.js`, survival_log's `marking`, defendSelf's swing stamp in `skills.js`). A frame in another package is named with it: `cb mineflayer-pvp/PVP.js:213`;
  - for a hit mineflayer-pvp sends from its `physicsTick` loop (the `!attack` kill loop, defendSelf, the hunting reflex), whoever called `bot.pvp.attack` for that target, which `attachPvpCallers` remembers (`initBot`, after the plugin; the last 50 targets): `attackEntity skills.js:1023 via mineflayer-pvp`;
  - `no caller: <package>` when no frame is the bot's own (`mineflayer` for its own timers and events, `node` for a bare timer). An unattributed hit always says so.
- The Better Combat wrapper takes the caller when `bot.attack` is called and holds it while its packet is written, so a hit sent after its cooldown wait names that caller, not the timer (`bot.forge.bcAttack.firingCaller`). A packet written outside the wrapper (`bot.attackVanilla`, say) is named from the stack at the write.
- **replaced:** each waiting call a newer one replaced (the `replaced` count), as `<caller> -> <target> by <caller> -> <target>` (`bot.forge.bcAttack.takeReplacements()`). Left out when none. The wrapper keeps at most 20 between two lines (the oldest are dropped).
- At most 8 targets and 4 replacements are printed per line, then `+N more`. The numbers before them are unchanged.

## Soak 15: stack sizes, rejected clicks and refused digs

**The server's stack sizes in `bot.registry`** (`src/stack-sizes.js`, in `initBot` right after `extendRegistry`, before any window arrives).
- StackUp 0.2.5 raises stack sizes on this pack (dirt piles, rocks and sticks 256; dirt, cobble and planks 128) and some go down (modded tools 1). `bot.registry` had 64 for every modded item and minecraft-data's value for vanilla ones.
- prismarine-windows predicts every click with that `stackSize`, and a 1.12 server sends no slot update after a click it accepts (`EntityPlayerMP.isChangingQuantityOnly` during the click's `detectAndSendChanges`). So each merge past 64 left mineflayer's window silently wrong, and a later click on that slot was rejected (18 `Server rejected transaction` lines in soak 15; `/home/rv/soak15-net-forge-clicks.md`).
- `applyStackSizes` writes rotn-data's dumped `stackSize` (the runtime value, StackUp applied) with `applyProperties`: entries are swapped in every map, never changed in minecraft-data's shared objects. prismarine-item reads `stackSize` when it makes each `Item`. On the pack about 7,100 items differ (6,849 modded, 249 vanilla). One line: `[forge-bridge] stack sizes: N items from the dump (V vanilla, M modded) differ from 64 or minecraft-data, e.g. betterwithmods:dirt_pile 256, …`.
- **Per item, not per stack** (#618 review 5): Forge's `Item.getItemStackLimit(ItemStack)` can depend on a stack's meta or NBT, but the dump records one `stackSize` per item (its variant entries carry none) and prismarine-item takes it from the item type. An item whose limit varies by stack keeps its item value; the dump cannot show whether any item on this pack does.
- Nothing in `src/agent` computes 64 per slot; the stack-size readers are mineflayer's and prismarine-windows' click predictions (`fillSlotWithSelectedItem`, the craft result's `maxTransferrable`, `putSelectedItemRange`, `findItemRange(notFull)`), which now match the server.

**A line for each rejected window click** (`src/click-diagnostics.js`, read only):
- `[forge-bridge] click rejected: window 0 slot 11 (mode 0, button 0, action 812); client before the click: slot betterwithmods:dirt_pile x8, cursor -, grid [-, -, -, -]; server after it: slot -, cursor -, grid [-, -, -, betterwithmods:dirt_pile x1]`
- The client's view is recorded when the `window_click` is written; the server's comes from its resend after the rejection (`window_items`, then the cursor's `set_slot` -1/-1). The server performs a rejected click too, so its side is after the click. `grid` is the 2×2 crafting grid (window 0 only). With no resend within 1 s: `server: no resend within 1000 ms`. At most 50 lines per connection, then once: `[forge-bridge] click rejected: 50 lines logged; further rejections on this connection are not`. Its timers are `unref`'d (#618 review 3).

**A line when the Forge rule refuses a dig** (`src/dig-refused.js`): `bot.dig` throws `dig time for X is Infinity` (Tool Progression keeps the held item from X), once per block and position:
- `[forge-bridge] dig refused: undergroundbiomes:metamorphic_stone:6 at -58, 55, -50 (pickaxe level 0, hardness 0.9); held planks:1 (no pickaxe level); pickaxe tools: stone_pickaxe (level 0) off hand; rule: held Infinity, stone_pickaxe 350 ms`
- The tools are those of the block's harvest tool class; when the block names none (or is not in the dump) they are the pickaxe's, labelled `pickaxe tools (default class):` (#618 review 4), wherever they are in the player window: `hotbar <n>`, `main <slot>`, `off hand`, `armour <slot>`, `grid <slot>`, `cursor`. `rule` is the installed `digTime` for each as if held. In soak 15 the stone pickaxe was in the off hand (#614's `rearmWeapon`), out of sight of `equipForBlock` and the pathfinder (`inventory.items()` is slots 9–44).
- The error is rethrown unchanged; nothing else about the dig changes.
- At most 100 lines per connection (#618 review 1), then once: `[forge-bridge] dig refused: 100 lines logged; further refusals on this connection are not`.

## Soak 16: a craft the server makes into another item

**The server's result, not the recipe's** (`patches/mineflayer`, `lib/plugins/craft.js` `grabResult`).
- Two pack recipes can take the same grid: 9 sticks are DungeonTactics' `planks_from_sticks` and AncientBeasts' `stick_wall`. The server (FastWorkbench, `CraftingManager.findMatchingRecipe`) makes the first in its registry, the stick wall. mineflayer wrote the chosen recipe's result (planks x1) into slot 0 and clicked it; the server took the stick wall, used up the sticks and rejected the click (soak 16's `test/evidence/g4/g4soak-16-20261125/driver.log`, lines 615-617).
- The server sends slot 0 (`set_slot`) from the grid click, before that click's confirm, which `bot.clickWindow` waits for; so `window.slots[0]` is the server's result when `grabResult` runs. Now:
  - another item (or another metadata, when the recipe names one): no click; `bot.craft` throws `crafting: the server makes <name> x<n> from this grid, not <expected>` (mineflayer's `craft()` wraps it, so the message starts with `Error: `);
  - empty: it waits up to 500 ms for slot 0, then throws `crafting: the server has no result for this grid (expected <name> x<n>)`;
  - the same item with another count: the server's stack is taken as it is.
  - Neither message matches skills' `inventory_sync` `REJECTED`, so `guardInventory` does not retry. Nothing is used up: at a table `craft()` closes the window and the server puts the grid back; the 2×2 grid waits for skills' `returnGrid` (#619).
- **A line for each** (`src/craft-refused.js`, from the patch's `craftResultRefused` event):
  - `[forge-bridge] craft refused: window 1 (minecraft:crafting_table): the server makes ancientbeasts:stick_wall x1 from this grid, not planks x1; nothing taken`
  - `[forge-bridge] craft refused: window 0 (minecraft:inventory): the server has no result for this grid, expected planks x1; nothing taken`
  - At most 50 lines per connection, then once: `[forge-bridge] craft refused: 50 lines logged; further refusals on this connection are not`.

## Soak 20: the held slot after a death's respawn

**Sent again on every respawn packet** (`patches/mineflayer`, `lib/plugins/inventory.js`; soak 20's `test/evidence/g4/g4soak-20-20261128/driver.log`, lines 2733-2751).
- Soak 20, 01:47:39-01:50:07: after the death, every block the bot placed "did not stay (placed twice; now air)", with the held dirt at 24 before and after. The 24 dirt was real: Corpse Complex kept it as the main hand.
- **What the server does** (`javap` on Forge 14.23.5.2860's binpatched `pl`, `oq` and `pa`):
  - A death's respawn (`PlayerList.recreatePlayerEntity`, `pl.a(oq, int, boolean)`) makes a new player. Its inventory is empty and its held slot (`InventoryPlayer.currentItem`) is 0, because `copyFrom` copies neither without `keepInventory`.
  - `PlayerEvent.Clone` (at `copyFrom`'s end) puts back what the mods kept. Corpse Complex puts the main hand, off hand and armour back at their old indexes (`InventoryHandler.retrieveInventory`). lifescroll puts the spawn scroll back at index 0.
  - The server then sends the whole window 0 (`j_`, `addSelfToInternalCraftingInventory`), but **no `held_item_slot`**. Only the login and `syncPlayerInventory` (`pl.g`) send one.
  - A dimension change (`transferPlayerToDimension`) keeps the same player and calls `pl.g` (bytecode 173), so its slot stays in step.
- **What mineflayer did:** it kept `bot.quickBarSlot`, and `setQuickBarSlot` and `equip` send nothing for the slot already selected. So every place and hit went out with the server's slot 0, most likely the scroll.
  - The server placed nothing from it. It answered with two `block_change`s (`processTryUseItemOnBlock`, `pa.a(ma)`, bytecode 310-351) and no `set_slot`.
  - A right-click in the air (eating) with the scroll in the server's hand would have warned, and the next one would have used the scroll (`scripts/events.zs`).
- **Now:** on every `respawn` packet, when a slot is selected, the patch writes `held_item_slot` with `bot.quickBarSlot` and emits `respawnHeldSlotSent` (the slot). This is harmless on a dimension change, where the value is the same. Before the login's slot (`quickBarSlot` null), nothing is sent.
- **A line for each** (`src/respawn-effects.js`), once the respawn's window 0 has come (else after 2 s, with the client's view):
  - `[forge-bridge] respawn: held slot 4 (window slot 40) sent again (the new player holds slot 0 until told); hotbar 36 lifescroll:spawnscroll x1, 37 empty, …, 40 dirt x24 (held), …, 44 empty`

## Soak 18: a craft result with no room in the inventory

**Thrown on the ground, and `bot.craft` still resolves** (`patches/mineflayer`, `lib/plugins/craft.js` `grabResult`, `lib/plugins/inventory.js` `putSelectedItemRange`; soak 18's `test/evidence/g4/g4soak-18-20261127/driver.log`, lines 2143-2147 (the craft) and 2311-2352 (the full inventory, 36 stacks)).
- Soak 18, 21:39:07: 4 of 5 rhyolite rocks went into the 2×2 grid, the 5th back into its slot, so the full inventory stayed full. `putAway(0)` took the cobblestone onto the cursor, found no stack of it with room and no empty slot in 9–44 (the off hand and the grid are never tried), and threw it: a slot -999 click. The server's `Container.slotClick` drops the cursor at the bot's feet (`afr`, bytecode 543–582), where a full inventory cannot pick it up. `bot.craft` resolved; only skills' count check saw that nothing came.
- Part of a result can go this way too: planks x4 with one planks stack 2 short of full puts 2 into it and throws 2.
- A rejected -999 click leaves the result on the cursor, and `bot.craft` throws; the next close of window 0 drops it anyway (`Container.onContainerClosed`, `afr.b(aed)`). That case has a `click rejected` line and no event.
- **Nothing changes about what is crafted or where it goes.** The patch only reports it:
  - `inventory.js`: `bot.emit('cursorTossed', { windowId, item })` just before every -999 click of `putSelectedItemRange` (`item` is a snapshot of the cursor's stack taken before the -999 click, the part being thrown; the click clears the live stack).
  - `craft.js`: when any of the result was thrown during `grabResult`'s `putAway(0)`, `bot.emit('craftResultDropped', { windowId, windowType, result, name, metadata, count, thrown, position })`. `result` is the label (`undergroundbiomes:igneous_cobble:2 x1`), `name` the registry name, `count` the server's result count, `thrown` how many of them were thrown, `position` the bot's block position (a `Vec3`). skills can listen to it. The event is emitted synchronously, before `bot.craft` resolves, so a listener that throws makes `bot.craft` reject after the result was already thrown: a listener catches its own errors.
- **A line for each** (`src/craft-refused.js`, which already logs the refusals; its own 50-line cap):
  - `[forge-bridge] craft result undergroundbiomes:igneous_cobble:2 x1: thrown on the ground at -169, 69, -133 (window 0, minecraft:inventory): no inventory slot had room`
  - `[forge-bridge] craft result planks x4: 2 into the inventory, 2 thrown on the ground at -169, 69, -133 (window 0, minecraft:inventory): no inventory slot had room for them`
  - At most 50 lines per connection, then once: `[forge-bridge] craft result: 50 lines logged; further thrown results on this connection are not`.

## Soak 17: a click right after a dig

**The tool's damage the server never sent** (`patches/mineflayer`, `lib/plugins/inventory.js` `digClickHold`, `lib/plugins/digging.js`; soak 17's `test/evidence/g4/g4soak-17-20261126/driver.log`, line 2105).
- 18:03:58: `click rejected: window 0 slot 31 …; client before the click: slot stone_pickaxe:79 x1 …; server after it: … cursor stone_pickaxe:80 x1`. The escape dug, then at once equipped a block (skills' `equipToHand`: a mode-2 swap that put the pickaxe into slot 31), then put the pickaxe in the off hand (a mode-0 click carrying it).
- A 1.12 server runs a tick's queued packets before its entity updates. The STOP broke the block and damaged the pickaxe; the swap, in the same tick, was accepted, and an accepted click runs `detectAndSendChanges` with `isChangingQuantityOnly` set: every changed slot is recorded as sent and **none is sent** (`processClickWindow`, `pa.a(lf)` bytecode 167–233; `sendSlotContents`, `oq.a(afr,int,aip)` bytecode 31–38). The client kept 79 until the server rejected the next mode-0 click on the pickaxe (it compares damage) and resent the window.
- mineflayer has a wait for this (500 ms after a dig, hotbar clicks only), but it never ran: `new Date() - bot.lastDigTime` with `lastDigTime` from `performance.now()`.
- **Now:** when a dig's STOP is sent (digging.js emits `digStopSent`), every window click waits for the server's block update at that position (`block_change`, or a `multi_block_change` with it), then 50 ms for the same tick's slot updates; at most 500 ms in all (a block update that never comes). The server sends block updates after the tick's packets, so a click sent after one is handled in a later tick, after the damage went out. The cost: about a tick and a round trip, only for the first click after a dig.
- **Limits** (#664 review):
  - **A STOP below progress 0.7 is not covered.** The server sends the block back in that STOP's tick, which ends the hold, and breaks it a few ticks later with its delayed destroy. That break's damage is sent in its own tick: `EntityPlayerMP.onUpdate` runs the delayed destroy before `detectAndSendChanges` (`B_`, bytecode 4 and 38), so it is not hidden. But a mode-0 click on the tool sent while that `set_slot` is on its way is still rejected, and the caller's resync answers it.
  - **The grace is always the whole 50 ms.** A window-0 `set_slot` does not end it early: one tick's slot updates need not come in one read, and a dig that damages nothing sends none.
  - **A chunk with 64 or more block changes in one tick is not covered.** Forge's `clumpingThreshold` is 64 in the pack's `forge.cfg`, and above it the server sends a `map_chunk` of the changed sections, not block updates (`PlayerChunkMapEntry.update`). The hold then runs to its 500 ms cap.

## The offline fake Forge server (soak 16 tooling, item (c))

`test/fake-forge-server.js` (the FML handshake), `test/fake-containers.js` (window 0 and the FastWorkbench table) and `test/fake-dig.js` model the 1.12.2 / Forge 14.23.5.2860 server code read with `javap`, so protocol-shaped bugs (soak 9's hang, soak 14's stale effects, soak 15's clicks) can be replayed through Mindcraft's real `initBot` and mineflayer, offline. `test/craft-world.js` `startRotnWorld` builds a world for a test: Run A ids, the stone floor, the window model with the pack's StackUp sizes (`dumpMaxStack` from rotn-data's dump), and optionally the dig model. Tests elsewhere (`src/`, `test/unit/`) can import these by path.

**Window clicks** (`fake-containers.js`):
- mode 0: the slot click runs first; the client's stack before the click is compared with the server's; accepted: confirm `true` and **no slot echo**; rejected: confirm `false`, the whole window and the cursor, and clicks ignored until the client's ack;
- mode 2 (number key): `SWAP` returns an empty stack, so it is always accepted and never echoed; modes 1, 4 and the rest are rejected and recorded;
- **closing window 0** (`ContainerPlayer.onContainerClosed`): the cursor stack is dropped **with no packet** (`EntityPlayerMP.closeContainer` only closes and posts the Forge event), the crafting result is cleared with no packet, and each 2×2 grid stack goes through `InventoryPlayer.placeItemBackInInventory`: `storeItemStack` (the held slot, the off hand, then inventory 0–35, merging below both the item's and the slot's limit), else `getFirstEmptyStack` (0–35: the hotbar first), else dropped; each placed part is sent as `set_slot` window −2 (which mineflayer ignores), and the next tick's `detectAndSendChanges` sends the changed window-0 slots;
- **closing the table** (`ContainerWorkbench.onContainerClosed`, from `ContainerFastBench`'s): the same, for its 3×3 grid: the cursor dropped with no packet, each grid stack put back, then window 0's slots changed since the table opened;
- **a chest** (`startRotnWorld({ chest: true })`, at `CHEST`; #633 review 2): `ContainerChest`, window type `minecraft:chest`, slots 0–26 the chest and 27–62 the player's 9–44, opened with `open_window` and `window_items`; the same click rules; closing it drops the cursor and sends window 0's changed slots; its contents stay between openings;
- **one container at a time** (#649 review): opening the chest closes an open table with `close_window` for its id (`displayGUIChest`'s `closeScreen`, bytecode 64–76); opening the table closes an open chest with no packet (FML's `openGui`). A `close_window` closes the open container whatever its id, as on the server; one with another id is recorded in `state.closedOther`;
- **recipes** are matched first to last (the server's registry order); `setRecipes` replaces them, and `maxUses` (a test hook) makes one stop matching after that many crafts;
- `inventoryDiff(window, state)` lists where mineflayer's view and the server's differ: the silent divergence no rejection shows.

**Digging** (`fake-dig.js`): the server's own held item (its copy of window 0). START: an instant break at 1.0, else the dig starts. STOP (`blockRemoving`, at the dig's position): progress `f = relHardness × (ticks + 1)`; 0.7 breaks; else the one delayed-destroy slot is armed for that block when none is held (a later early STOP, on any block, arms nothing while it is held); `destroyPos` is kept. ABORT: the dig stops. After STOP and ABORT alike the block is sent back when it is not air (`processPlayerDigging`, offset 446). Every tick the held slot is re-evaluated with the **current** held item: released on air, broken at 1.0; so a block Tool Progression keeps from the held item (relative hardness 0) holds the slot until a tool that can break it is held (#629 review). The relative hardness is the client's own dump-based rule, taken from its tick-rounded time, so a wrong rule is not found this way and a case right at 0.7 or 1.0 is not trustworthy; a difference of state between client and server is found.

**The server tick** (`fake-tick.js`, `startRotnWorld({ serverTick: true })`; soak 17): the serverbound play packets (`QUEUED`) are held and run at the next 50 ms tick in the order they came, then the dig model's delayed destroy, then window 0's `detectAndSendChanges` (fake-containers' `tickModel`: the slots last sent are kept, and each changed one is sent at the tick's end). An accepted click runs it at once quantity-only: recorded, not sent (`state.unsent`). The dig model then damages the held tool by one on every block the player breaks (`toolDamage`), and can send a broken block as a `multi_block_change` (`state.multiBlockChange`). Off by default: the other tests keep the immediate answers.

**Respawns** (`fake-forge-server.js`): `respawnAfterDeath` (no effect packet, as `recreatePlayerEntity`) and `changeDimension` (the effects resent after the respawn, as `transferPlayerToDimension`). With window 0 (`fake-containers.js`, soak 20): `respawnAfterDeath({ keep })` empties the inventory, puts the kept stacks back at their slots and sets the held slot to 0, then sends the respawn, the position and window 0, but no `held_item_slot`. `changeDimension(dimension)` keeps the inventory and the held slot, and sends the respawn, the position, window 0, the health and the server's `held_item_slot`. Every `held_item_slot` from the client is recorded in `state.heldLog`. The fake login sends no `held_item_slot` (the real one does, from `currentItem`), so `bot.quickBarSlot` starts null there until the first equip.

**Not modelled:** click modes 1 and 4–6, NBT and `getNBTShareTag`, per-stack stack sizes, containers other than window 0, the table and one chest (no double chest), item entities and pickups, neighbour updates, the reach check, combat, movement checks (the server trusts positions), TPS below 20 (the tick model's ticks are all 50 ms).

**Found with it, and fixed** (`patches/mineflayer`, `lib/plugins/inventory.js`): mineflayer 4.33 built prismarine-windows from `bot.version`, not `bot.registry`, so every window's own `Item` class (window 0 and containers) used a fresh 1.12.2 registry. A stack prismarine-windows makes itself (a right-click into an empty slot, a split: `Window.js` 104, 272) got the plain 1.12.2 size: 64 for vanilla items, 1 for an item minecraft-data does not know (every modded one), so #618's sizes did not reach it. Live in mineflayer's `transfer` (a chest `deposit`/`withdraw` of part of a stack right-clicks one at a time: after the first, the client stopped adding a modded item while the server went on). The patch builds it from `bot.registry`, the same object forge-bridge extends in place.

## Other protocol changes

- **Triumph advancements (G1 Batch B+C).** Triumph 3.19.2 (mod id `triumph`) writes `ExtendedDisplayInfo` into `play.advancements`. Flag bit 8 is set, and colours, line options, extra connections and a position are appended (`javap`, details in `reid.js` `triumphTypes`). minecraft-data's vanilla layout fails on it, and the parse error ended the packet stream.
  - When the ModList has `triumph`, `advancements` is kept as an **opaque buffer** (`{ data: restBuffer }`); the bot never needs it.
  - `triumphTypes()` is kept as an offline decoder. It reads both real packets to the last byte, but it is not used on the wire.
- **Parse safety net.** A non-partial parse error makes protodef end nmp's packet stream: nothing arrives afterwards, and the keep-alive times out.
  - For a short allowlist of cosmetic clientbound packets (`DROPPABLE_ON_PARSE_ERROR` in `bridge.js`), the error is logged and captured with the full packet bytes, and the packet is dropped (`bridge.stats.droppedPackets`). The stream continues.
  - The allowlist is `advancements`, `select_advancement_tab`, `statistics`, `unlock_recipes`, `craft_recipe_response`, `boss_bar`, `playerlist_header`, `sound_effect` and `named_sound_effect`. `world_particles` and `title` are left out on purpose: mineflayer's fishing waits for particles, and RotN may announce invasions in titles.
  - Each drop is logged with "(dropped, allowlisted)". The first drop of each packet name emits a `droppedPacket` event (`{state, name, message}`) on the bridge.
  - A **PartialReadError** (a read past the packet's end) is different: protodef itself drops that packet, for any packet including essential ones, and never ends the stream. That is upstream behaviour, not this safety net. The bridge logs it with "(dropped by protodef)", counts it in `stats.partialReadErrors`, captures its bytes and emits `parseError`, so a lost essential packet is visible.
  - Everything else (chunks, entities, slots, `keep_alive`, position, ...) still fails loudly, and so does any login-state error.
- Parse-error and partial-packet capture records now keep packets up to 8 MiB in full; the old limit was 64 KB, which lost the first Batch B packet.

- **Entity metadata type ids** are VarInts. minecraft-data 1.12.2 says `i8`, but Forge mod serializers start at 256. This override applies on every Forge connection, as a customPackets override rather than a minecraft-data patch. An unknown serializer id throws instead of misreading. The FML EntitySpawn decoder then keeps the rest of the message raw.
- **Parse errors.** Every deserializer nmp creates is wrapped. A PartialReadError, or a packet with unread trailing bytes, is counted in `bridge.stats` and logged, and the raw bytes go to the capture. Normally protodef drops these packets silently.
- **Kick classification** (`src/kicks.js`) maps reasons to the ADR 0003 exit codes: 0 clean, 1 transient, 3 fatal.
  - Fatal kicks: mod rejection, vanilla client rejected, not whitelisted, banned, no Minecraft licence, outdated client. The ban rule matches only the vanilla ban screens (`You are banned`, `Your IP address is banned`, `multiplayer.disconnect.banned*`), not any message containing "banned".
  - Auth kicks (`Failed to verify username`, `Invalid session`) are transient with `retryCap: 3`: the session server has hiccups, but three in a row means the login needs a human.
  - `createRestartPolicy()` turns a classification into `{restart, delayMs, exitCode}`: 10 s doubling to 5 min, reset after 10 min connected, and a capped category becomes fatal at its cap. Both sides of the contract live in `src/exit-contract.js`, which `src/process/agent_process.js` (Mindcraft's main process) uses.
  - **Agent side.** `initBot` puts `bot.forge.recordExit()` on the bot. `agent.js` calls it on its exit paths, under a lead-approved ownership exception (net-forge PR for the PR #19 follow-ups). It writes `{category, exitCode, retryCap?}` to `MINDCRAFT_EXIT_REASON_FILE` and returns the exit code:
    - A disconnect or kick returns the kick's code (`bridge.lastKick`, or `classifyKick` of the raw reason without a bridge): 3 for fatal, otherwise 1.
    - `cleanKill` while still connected (`!restart`, the stuck mode, mindserver `restart-agent`) returns 1 with `requested_restart`. After a kick, `cleanKill` reports the kick instead, so a kick never skips the backoff.
    - A startup error returns 3 if it carries `exitCode: 3` (the `initBot` setup refusals), otherwise 1, never 0. An invalid bot name exits 3, and so does `init_agent.js` for errors with `exitCode: 3`.
  - **Main side,** `decideAgentExit()`:
    - Exit 1 restarts the agent in-process after the backoff. A `requested_restart` restarts at once and adds nothing to the backoff streak, but a session of 10 minutes or more still resets it. More than 5 of those within 10 min fall back to the backoff, so a loop cannot hammer the session servers with logins.
    - Exit 3 ends the main process with 3, plus a line for the human. In multi-bot mode (one main process, several agents) this also stops the sibling agents, as upstream's "code > 1" did. Run each bot as its own single-bot service if one bot must not stop the others.
    - Exit 2 and 4 stay task codes.
    - Exit 0, and a requested stop (mindserver `stopAgent`/`destroyAgent`, SIGINT, SIGTERM), end the main process with 0 when `MINDCRAFT_SINGLE_BOT_SERVICE=1` (the `mindcraft-rotn@<bot>` unit), so systemd sees the stop. Otherwise the main process stays up. `forceRestart()` is never a stop. A `stop()` while a backoff restart is pending also ends a single-bot service with 0.
    - "Connected" for the 10-minute reset is measured from the agent's spawn, so it includes the login.
  - The reason file sits in a private `mkdtemp` folder per agent (mode 0700 on POSIX), so its path cannot be predicted. The folder is removed when the main process exits.
    - A file over 4 KB is ignored unread.
    - If no folder can be made, the contract falls back to exit codes alone.
  - No real run has shown reconnect or exit-code behaviour yet. The G1 spike and driver run without `agent_process.js`.

## Capture format

Captures are JSONL, one object per line, written synchronously. `kind` is one of:

- `payload`: a plugin-channel message, in either direction, with base64 data and a decoded summary.
- `packet`: selected play packets, capped per name: `map_chunk`, `window_items`, `set_slot`, `entity_effect`, `remove_entity_effect`, `login`, spawns and `entity_metadata`. Outgoing `window_click`, `set_creative_slot`, `held_item_slot`, `use_entity` and `arm_animation` are capped as `C2S:<name>`. With the `bettercombat` payloads, the last two give the gaps between hits on both attack paths.
- `event`: handshake states, registries, kicks, end.
- `parse_error` and `partial_packet`.

Limits, so a soak run cannot fill the disk:

- Payloads are capped per direction and channel: 2000 records by default (`defaultChannelLimit`), overridable per `"<dir> <channel>"` or channel name (`channelLimits`). `FML|HS`, `REGISTER`, `UNREGISTER` and `FORGE` are never capped. The first drop on a channel writes one `channel_limit` event.
- Payloads over 1 MiB (`maxPayloadBytes`) are recorded without their bytes (`bytesOmitted: true`).
- Past 256 MiB (`maxFileBytes`) the writer records one `capture_full` event and drops the rest.
- The closing `capture_closed` event is always written. It has per-channel and per-packet counts and the dropped totals.

Redaction happens at write time. The bot's username and UUID become same-length placeholders, in raw, dashed and hex forms. Login-state packets (encryption, session) are never recorded. Raw captures stay in `captures/raw/`, which is git-ignored. Only sanitized excerpts become fixtures.

`tools/capture-summary.mjs <file>` prints counts per channel, kicks, parse errors, chunk bits per block and biome formats.

## Tools

- `tools/build-collision-overrides.mjs --pack <server pack zip> [--check]`: rebuilds `data/collision-overrides-3.3.4.json` from the pinned pack (SHA-256 checked) and rotn-data's dump; runs no mod code. Needs `xz` on `PATH` to unpack Forge's LZMA SRG table (Git for Windows ships it; `apt install xz-utils` on Ubuntu). It reuses rotn-data's zip readers from `tools/build-falling-blocks.mjs`.
- `tools/msa-login.mjs <Bot>`: the human's one-time device-code login. It prints only the Minecraft profile name, never a token.
  - `MINDCRAFT_PROFILES_FOLDER` must be outside every git work tree: it walks up looking for `.git` (a folder, or a file in a worktree), from both the given path and its real path, so a junction or symlink into a repo is refused too. It creates the folder with mode 0700, and chmods it on POSIX (`src/secret-folder.js`).
  - It clears `DEBUG` before prismarine-auth loads, so the `debug` package cannot log HTTP details.
- `tools/g1-spike.mjs`: the G1 spike. It uses Mindcraft's real `initBot` against a disposable test server, normally inside `deploy/test-server.sh run ... --`. It logs in, stays `--minutes`, chats both ways (the `say` check uses the server console), walks, and writes `capture.jsonl`, `registries.json` and `summary.json`.
  - `--mode handshake` is Run A. It is for a server started with `--capture`, which closes the connection right after the handshake.
  - `summary.json` records `walkMethod` (`pathfinder` or the `forward-control` fallback) and the blocks under the bot at spawn and along the walk, with the synced Forge registry name next to `bot.registry`'s, as a cross-check. Its `scope` field says that the spike does not test reconnects or exit codes.

- `tools/chunk-section-fixture.mjs <capture.jsonl> <chunkX> <chunkZ> <sectionY>`: cuts one chunk section out of a capture's `map_chunk` as a test fixture. It keeps only that section's bytes (block states and light): no biomes, no block entities, nothing else from the capture. Captures stay in `captures/raw/` and are never committed.
- `tools/g1-driver.mjs`: the G1 **gate** driver for harness-ops' runner (`test/runner/DRIVER.md`). It is Mindcraft's real `initBot` with forge-bridge on, plus the runner's scenario protocol (`attachScenario`: hello once, echo the whispered token, walk on request, stay until SIGTERM). The runner decides pass or fail from the server log.
  - It needs `MINDCRAFT_PROFILES_FOLDER` and never starts a device-code login: `initBot(name, { onMsaCode })` makes a stale cache exit 3.
  - Kicks: exit 3 when the runner's `FATAL_KICKS` or forge-bridge's `classifyKick` says fatal, otherwise 1. SIGTERM exits 0.
  - **Before join** (`tools/driver-exit.mjs`): never 0.
    - A login that fails before the bot joins (G2 batch 2's auth failure, which nmp reports only as an `error`) exits at once, with no `end` needed.
    - **Exit code by HTTP status:** the error's own status, or for nmp's "Failed to obtain profile data" the one the profile-fetch diagnostics captured.
      - 401 and 403 (the profile fetch or Xbox) and 404 (does not own Minecraft) exit **3**.
      - So does a permanent XSTS XErr (`PERMANENT_XSTS_XERRS`, prismarine-auth's own `xboxLiveErrors` table: no Xbox profile 2148916233, ban, child account, terms, region, proof of age, playtime, under 18). The patched prismarine-auth attaches it as `err.xerr`.
      - Network errors, timeouts, 5xx, other statuses and other XErrs exit **1**.
    - An event loop that drains without a stop also exits 1.
    - Before join the `error` event never has the message: it has `phase: before_join`, `errorClass`, `code` (for example `ECONNREFUSED`), `status`, `statusSource` and `kind`. The same goes for unhandled rejections.
    - The `end` event carries `joined` and `beforeJoin`, and setup `fatal` events carry `beforeJoin: true`, so the runner can tell "exited before join".
  - Switches: `ROTN_DRIVER_AUTH` (`offline` for loopback tests only), `ROTN_DRIVER_FORGE_BRIDGE` (default `on`), `ROTN_DRIVER_CAPTURE` (default `1`, `captures/raw/`), `ROTN_DRIVER_MODLIST_FILE`.
  - **G2:** it also answers the G2 protocol (`scenario-blocks`, `-blockat`, `-entities`, `-items`) through `attachG2` with `loadAgentNames`, the agent's own naming path. Names come from `bot.registry` as forge-bridge extends it, and translation from `src/utils/mcdata.js` `toNew`/`toOld`. It logs a `g2_adapter` event: its `source` is the mcdata.js module, or `fallback` (stock names, no translation) when mcdata.js cannot be imported. `ROTN_DRIVER_CHUNK_WAIT_MS` sets how long the census waits for the cube's chunks (scenario-protocol's default, 30 s, when unset). The effective value is logged in `g2_adapter` as `chunkWaitMs`, with `chunkWaitSource`. harness-ops' reference driver uses stock mineflayer, which a Forge server rejects at the handshake, so this is the driver for real G2 runs.
  - Its `DRIVER {json}` lines add the handshake result, registry sizes, `walkMethod` and the block under the bot with its Forge registry name. `walkMethod` is the scenario's: its `method` field if `walk()` reports one, otherwise `scenario-protocol walk()`.
  - **Probe P1** (not a gate): with `ROTN_DRIVER_PROBE=1`, `tools/probe-commands.mjs` also answers `probe-craft`, `probe-place` and `probe-eat`. The input and the exact reply contract are in "Probe P1: commands and reply contract" below.

## Probe P1: commands and reply contract (v1)

This is the contract between `tools/probe-commands.mjs` (the bot side, net-forge) and harness-ops' P1 scenario (`test/scenarios/probe/probe-craft-place.mjs`, `test/runner/lib/probe.mjs`).
- The code holds it as `PROBE_REPLY` and `PROBE_CONTRACT_VERSION`.
- `checkProbeReply(reply)` lists every way a reply breaks it, so a fake driver can be tested against it.
- P1 is a probe, never a gate. The plan is in `coord/STATUS-net-forge.md`.

**Switch.** The commands exist only with `ROTN_DRIVER_PROBE=1` in the driver's environment, which the scenario sets. Auto-eat is turned off at spawn (`DRIVER {"type":"probe_ready","autoEat":"off"}`).

**Input: console whispers only.**
- **The sender.** A command is the whole text of a console `tell <bot> ...`. The bot accepts only the 1.12 chat component `{"translate":"commands.message.display.incoming","with":["Server", <text>]}`, so the sender must be `Server` (the console; S1 check d).
  - Public chat and players' whispers start nothing; a player's whisper is logged as `probe_ignored`.
  - mineflayer's `whisper` text pattern is not used, because it also matches an op's `/say Server whispers to you: ...`. That shows as `[JQDAW] Server whispers to you: ...`, with translate `chat.type.announcement`.
  - Only an op could forge the exact component (`/tellraw <bot> {"translate":"commands.message.display.incoming",...}`). On the P1 test server the only op is the human, and no agent has op.
- **The form.** The pattern is anchored at both ends. A line that starts like a command but does not match its form exactly is answered `ok:false` as malformed, and is never run another way.
  - TOKEN is 6-32 lower-case hex characters, and each token runs once.
  - A position is `x,y,z`: integers, no spaces.
  - ITEM and the names in replies are full registry names (`minecraft:cobblestone`, `pyrotech:crude_axe`). Commands take **lower case only**: `[a-z0-9_.-]` before the colon and `[a-z0-9_./-]` after it. A name with a capital letter (`Pyrotech:Rock`) does not match, so the command is answered as malformed.

| Command | Does |
| --- | --- |
| `probe-craft TOKEN RECIPE_ID` | One craft in the 2x2 grid with rotn-data's dump recipe RECIPE_ID (e.g. `crafttweaker:pyro_crude_axe`). It goes through `convertRecipe` (the first variant the inventory covers) and mineflayer's `bot.craft`. |
| `probe-craft TOKEN RECIPE_ID x,y,z` | The same at the crafting table at x,y,z (RotN's FastWorkbench: FML OpenGui, then the synthetic window). |
| `probe-place TOKEN ITEM x,y,z FACE` | Holds ITEM and places it against the block at x,y,z on FACE (`up`, `down`, `north`, `south`, `east` or `west`). The block lands at x,y,z plus FACE (`up`: y+1). It waits up to `ROTN_DRIVER_PROBE_PLACE_TIMEOUT_MS` (default 10000, range 50-60000) for the server's update of that block to the placed block. |
| `probe-eat TOKEN ITEM` | Holds ITEM and eats one (`bot.consume`). At food 20 it fails at once, with no `use_item` sent. The error starts `food is 20, not below 20:`, because a 1.12 player cannot eat bread at full food. See the hunger setup below. |

**Hunger setup for `probe-eat`.** A new player starts at food 20 and saturation 5, so the scenario must lower food first. RotN 3.3.4 on normal difficulty works like this per server tick, read with `javap` from the pinned zip's jars:
- The Hunger effect adds `0.005 * (amplifier + 1)` exhaustion (vanilla 1.12.2).
- Hunger Overhaul's constant loss adds `0.01` exhaustion (`constantHungerLoss=true`).
- One step costs `4 / 0.85` ≈ 4.706 exhaustion (`hungerLossRatePercentage=85`), and at most one step is taken per tick (AppleCore; exhaustion is capped at 40).
- Each step takes 1 saturation; only when saturation is 0 does it take 1 food.
- At food 0, Hunger Overhaul deals 200 damage (`damageOnStarve`), so the setup must never get there.

What different setups do:

| Setup | Fresh player (20/5) | Saturation already 0 (food 18) |
| --- | --- | --- |
| `effect <bot> minecraft:hunger 10 10` | food 20, saturation 3: cannot eat | 16 |
| **`effect <bot> minecraft:hunger 20 24`** (P1) | **food 14**, saturation 0. Bread should then make it 17 (see "Bread" below) | 7 |

- **Only on a fresh bot.** `20 24` takes 11 steps. Once saturation is 0, that is 11 food.
  - An idle bot loses saturation to the constant drain: 0.2 exhaustion per second, so saturation is 0 after about 118 s. After that it loses 1 food every 23.5 s, and it is at food 11 about 5.5 min after joining. The setup would then take it to 0, which means 200 damage.
  - So run the effect only while food is at least 18. On a fresh test server, that means within about 3 minutes of the bot's first spawn, where P1's setup already is (straight after the join checks).
  - If the setup can come later, check the food level first and abort below 18.
- **Wait after the setup.** The effect runs in real time. With `20 24`, a fresh player's food first drops after about 10.5 s, and the whole effect takes 20 s. Send `probe-eat` at least 25 s after the effect command. An earlier `probe-eat` meets the fail-fast at food 20.
- **Bread: 3 points is expected, not measured.** `scripts/food.zs` (HungerTweaker) sets 3 hunger and saturation 0.2. But Hunger Overhaul also rewrites food values (`modifyFoodValues=true`, `useHOFoodValues=true`), and nobody has checked which one wins at runtime. Live checks should assert only that food rose. P1's `foodBefore`/`foodAfter` will measure it.
- **Offline model.** `simulateHunger` and `applyHunger` in `test/fake-containers.js` compute the same thing; `probe-test-server.js` uses them for its `effect` command.
  - They apply the effect at once, so the real-time wait above is **not** tested offline.
  - They leave out the constant loss before and after the effect, and the bot's own exhaustion. So the real server's food can only be lower, never higher.
  - Bread is the expected 3 points.

**Timing.**
- Commands run one at a time, in arrival order.
- Each has a **60 s** time limit (`COMMAND_TIME_LIMIT_MS`). At the limit the answer is `ok:false` with `timedOut: true` and `limitMs`.
- A result that finishes later is logged as `probe_late` and never answered.
- The next command waits until the hung one settles, at most 10 s more. After that, `probe_stuck` is logged and any open window is closed.
- Chat answers are spaced 1.2 s apart.

**Reply.** Exactly one stdout line per command, which is the line the scenario reads:

    DRIVER {"t":"<ISO time>","type":"probe","v":1,"token":"<TOKEN>","cmd":"craft"|"place"|"eat","ok":true|false, ...}

| Field | In | Type | Meaning |
| --- | --- | --- | --- |
| `t`, `type` | all | string | From the driver's event line: the time, and `"probe"`. |
| `v` | all | number | The contract version, `1`. |
| `token`, `cmd`, `ok` | all | string, string, boolean | The command's token; `craft`, `place` or `eat`; whether it worked, as seen from the bot. |
| `error` | every `ok:false` | string | Why (at most 300 characters). |
| `timedOut`, `limitMs` | time limit only | true, number | The 60 s limit was reached. Only the common fields come with it. |
| `line` | malformed only | string | The command text (at most 200 characters). |
| `recipe` | craft | string | RECIPE_ID as sent. |
| `table` | craft | [x,y,z] or null | The table position as sent, or null for the 2x2 grid. |
| `variant`, `variants` | craft, ok | number | The index of the variant used, and how many `convertRecipe` gave. |
| `result`, `resultMeta` | craft, ok | name; number or null | The result item and its meta. |
| `before`, `after` | craft, ok | number | How many of the result the bot held before and after. `ok` means `after > before`. |
| `ms` | craft and eat, ok | number | How long `bot.craft` or `bot.consume` took. |
| `tableBlock` | craft, ok | name or null | The block at the table position (`minecraft:crafting_table`), or null. |
| `item` | place, eat | name | ITEM as sent. |
| `ref`, `face`, `target` | place | [x,y,z], string, [x,y,z] | The block placed against, FACE, and where the block lands. |
| `before`, `after` | place, ok | name or null | The block at `target` before and after, as the bot sees it (null if not loaded). `ok` means it changed, and to `expected` when that is not null. |
| `expected` | place, ok | name or null | The block of the same name as ITEM if there is one, else null (then any change counts). |
| `updateMs` | place, ok | number or null | **The placement latency**: from the call to the server's update of `target` to `expected`. It includes the look (up to one tick). Null if the update never came. |
| `totalMs` | place, ok | number | The whole placement call. |
| `otherUpdates` | place, ok | number | Updates of `target` to something other than `expected` during the call. |
| `timeoutMs` | place, ok | number | The placement wait used. |
| `foodBefore`, `foodAfter` | eat, ok | number | The bot's food level before and after. It waits at most 2 s for the update. |
| `countBefore`, `countAfter` | eat, ok | number | How many ITEM the bot held. `ok` means food rose and the count fell by exactly 1. |

- **No other field is ever sent.** The driver does not report window clicks, transactions or the FastWorkbench window per command. Those are in the capture (`ROTN_DRIVER_CAPTURE=1`): `window_click`, `transaction`, `set_slot`, `block_place`, `block_change`, `use_item` and the `mod_window` event.
- **Verdicts.** Pass or fail is the scenario's, from the server's own commands: `clear <bot> <item> <meta> 0` counts and `testforblock`.
- **Failures.** `ok:false` replies carry the base fields of their command: `recipe` and `table` for craft; `item`, `ref`, `face` and `target` for place; `item` for eat. They may also carry the done fields, when the command ran to the end but did not work.
- **Chat.** Besides the stdout line, one chat line `probe TOKEN CMD ok|fail k=v ...` goes into the server log (at most 200 characters; spaces in values become `_`). It is for people reading the log, not part of the contract.

**Testing a scenario against the real module.**
- `packages/forge-bridge/test/probe-test-server.js` is a fake RotN test server behind the runner's server interface: `console(cmd)` and `log(n)` in the 1.12 log format, for every command on P1's console allowlist.
- `packages/forge-bridge/test/probe-test-server.test.js` drives the real g1-driver through harness-ops' `driverProcess` adapter with P1's steps, and checks every reply with `checkProbeReply`.
- For the scenario's own end-to-end test, pass that server and the adapter to `runScenario`.

## Tests

`npm test` covers `packages/forge-bridge/test/*.test.js`. Everything is offline.

- Codecs: VarInt, strings, every FML|HS message, and the pinned 346-entry ModList.
- `triumph.test.js` and `parse-safety-net.test.js`: the two real Batch C advancements packets (`test/fixtures/rotn-3.3.4/advancements-triumph.*`).
  - minecraft-data's vanilla layout fails on them, and the Triumph decoder reads them to the last byte.
  - Through nmp's real deserializer stream with the override, they are opaque and the next `keep_alive` arrives.
  - Without the override, the safety net drops them and `keep_alive` still parses; a malformed `set_slot` still ends the stream.
  - `e2e-initbot` and the g1-driver test send both packets during the session.
- `golden.test.js`: hand-written hex vectors for ModList, RegistryData, FML EntitySpawn and FML|MP. Each is built from Forge 14.23.5.2860's own serializers (`javap` on the pinned server pack's Forge jar), not from this package's encoders. Our decoders must read each vector, and our encoders must reproduce it byte for byte.
- The exact outgoing handshake sequence, using synthetic server messages built from the pinned mod list.
- `real-handshake.test.js`: **the real RotN 3.3.4 handshake** from G1 Batch A (`test/fixtures/rotn-3.3.4/handshake-runA.{json,bin.br}`, all 67 plugin-channel payloads, sanitized). The real server messages are replayed into `attachForgeBridge`, and the bridge must answer with exactly the bytes it really sent. It also checks the ServerHello, the 346-mod ModList (same entries as the pinned ping), all 52 RegistryData read to the last byte (`minecraft:blocks` 4896, ids above 4095), and the FORGE FluidIdMap.
- FML, FORGE, `jeid` and FML|MP decoders.
- `bettercombat.test.js` and `bettercombat-e2e.test.js`:
  - Better Combat's attack bytes against the `javap` layout, and the pacing against `bettercombat.cfg`.
  - The wrapper's waiting and fallbacks on a fake bot.
  - Run A's REGISTER.
  - `initBot` against the fake Forge server: on with the channel gives `arm_animation` then the `bettercombat` payload; off, or no channel, gives `use_entity`.
- REID `window_items`, `set_slot`, `window_click`, `entity_effect` and `remove_entity_effect`, through nmp's real compiled 1.12.2 protocol.
- The prismarine-chunk patch: a 16-bit global palette, VarInt biomes, local writes of 20-bit state ids, and `dump()` round trips with VarInt biomes. Reversing the patch fails all 9 chunk tests.
- `state-remap.test.js`: Forge's two-pass state ids, with mineflayer's real blocks plugin on a fake bot. Inputs:
  - the real section (-3,-4) y 64-79 from G2 batch 4's capture (`test/fixtures/rotn-3.3.4/chunk-m3-m4-section4.json`; that section's block states and light only, cut with `tools/chunk-section-fixture.mjs`);
  - the table from rotn-data's real catalog API (`stateMetaRemap().byBlock`) over its mini-dump fixture.

  What it checks:
  - Batch 4's three upper halves read as `double_plant` meta 11 without the table. With it they read as 10 in `blockAt`, `stateId`, `blocksByStateId`, the palette and `findBlocks`.
  - The 17 upper halves are the only blocks in the section that change. Lower halves are unchanged.
  - `block_change` and `multi_block_change` go through the table, including in a global-palette section. Doors, beds, tall grass and other blocks' meta 8-11 are unchanged.
  - Table building takes chains and cycles literally. A true conflict (an alias with another target) is skipped and logged. Every entry of rotn-data's real 3.3.4 table applies, with no conflicts.
  - **`pyrotech:worktable` (`0 → 1, 1 → 2, 2 → 0`):** network metas read as client metas 1, 2, 0 through chunk load, `block_change` and `multi_block_change`.
    - The same network data sent again gives the same result. This is a consistency check only: chunk load and `block_change` decode fresh bytes, so it cannot catch a double remap. The local-write check below is the real test.
    - The local write paths (digging's `_updateBlockState`, `update_sign`'s `setBlock`, `setBlockType`, `setBlockData`, pathfinder's `setBlockStateId`) leave a client id unchanged. This is checked after each write, because three stray remaps of a 3-cycle would hide the bug.
    - Against develop's prismarine-chunk patch (remap in `setBlockStateId`) or mineflayer patch (no remap in `block_change`), 2 tests fail each.
  - A global-palette target too wide for the section is left as sent, counted in `bot.registry.stateIdRemap.skippedTooWide` and logged once.
  - **Two servers, one table:** two registries sync the same block name at different ids (#82's Quark flowerpots, 1203 and 1263). Each built map, and each chunk, uses only its own server's ids.
  - The 4 chunk-path tests fail with the previous patch.
- `agent-process.test.js`: `agent_process.js` with a fake spawn, timers and exit. It covers the ADR 0003 table, the backoff and its reset, the exit-reason file (a fatal kick reported with exit 1, auth capped at 3 and reset after 10 min), requested restarts and their loop guard, single-bot stops and clean exits, `forceRestart`, a stop cancelling a pending restart, a child exiting with a code after `stop()`, the task codes, and the private reason-file folder.
- `registry-extension.test.js`: the extension against the real prismarine-registry, prismarine-block and prismarine-item for 1.12.2. It covers modded names, 16 states and the solid default, items, entities and biomes, an untouched shared minecraft-data, dummied and rebound entries, properties, and Block classes made before and after the extension. `e2e-initbot.test.js` checks the same through `initBot`: `blockAt` gives `pyrotech:rock`, and the inventory gives `pyrotech:crude_axe`.
- `fml-entities.test.js`: an FML-spawned entity, resolved through a mod-local table (string or object) and through the placeholder; with rotn-data's real table, `iceandfire:firedragon` (passive), `aether_legacy:cockatrice` (hostile), a thrown `iceandfire:dragonarrow`, and every modded mob in `common-mobs.json`.
  - It covers registry data, type (`other`, `projectile`, or the table's, checked with Mindcraft's real `isHostile`), size, angles, velocity and thrower, metadata, entity reuse, and failure cleanup.
  - A spawn whose metadata uses AquaAcrobatics' unknown serializer 14 (`entity-metadata-aqua-pose.json`) is applied with `forge.metadataError`.
  - `e2e-initbot` checks through `initBot` that the fake server's FML spawn reaches `bot.entities` as `other`, that vanilla `entity_teleport` and `rel_entity_move` update it, and that `entity_destroy` removes it.
- `exit-contract.test.js`: the agent side (`recordAgentExit`): kicks with and without a bridge, `cleanKill` before and after a kick, startup errors, and no reason file.
- `collectblock-patch.test.js`: the installed, patched collectblock with a fake bot. It covers an item picked up, never picked up (timeout), turned invalid, gone from `bot.entities` or replaced, and gone during the walk; a cancel during the pickup wait, and a new collect after it; 15 stop-loop cancels sharing one wait, with no new `error` listener, no MaxListeners warning, one `pathfinder.stop` and one timeout; and no listener left after a stopped or failed walk. Against stock 1.6.0, the first 9 fail or hang (cancelled by the test timeout). The two #570-review tests cover an abandoned collect whose walk ends later: during the next collect it keeps that collect's targets, sends no `collectBlock_finished` and reports no pickup, and a cancel still stops the next collect; and an abandoned block collect does not dig (its fake bot has everything a dig needs, so on #570's version it fails at the dig count, #573 review).
- `dig-time.test.js`: the Forge dig-time rule on the real 3.3.4 dump and the real 1.12.2 prismarine-registry, prismarine-block and prismarine-chunk.
  - **The rule:**
    - flint pickaxe on stone 600 ms, stone pickaxe 600 ms, wooden pickaxe 1150 ms;
    - the hand or an axe on stone `Infinity`; an oak log by hand 3000 ms;
    - `brick_block` at hardness 36 (level 1); a web by hand and with a sword;
    - efficiency, haste, fatigue, off the ground, hardness -1 and 0, rounding.
  - **Believable zeros:** sponge keeps prismarine's time.
  - **Regression:** where the dump agrees with minecraft-data, every vanilla tool digs every vanilla block in prismarine's exact time (over 1500 pairs).
  - **Install:**
    - only the world's `Block` class changes; a fresh class and another chunk class keep 7500 ms;
    - a second install does nothing; the listener is removed;
    - a throwing `stateOf` keeps prismarine's time.
  - **mineflayer's real digging plugin:** `bot.dig` by hand on stone rejects at once, with no packet and no hang.
  - **mineflayer-pathfinder:** `bestHarvestTool` picks the flint pickaxe, and a hand-only dig through stone costs `Infinity`.
  - `e2e-initbot.test.js` checks the install through `initBot`.
- `respawn-effects.test.js`: mineflayer's real entities and digging plugins on a fake client, with the Forge rule.
  - Mining Fatigue IV makes dirt by hand 925,950 ms; the respawn packet drops it (and Slowness), with `entityEffectEnd` for each, and dirt is 750 ms again; Mining Fatigue I sent after the respawn is kept (2500 ms), and `remove_entity_effect` still ends it.
  - `bot.dig` with the stale effect sends START and no STOP within 1 s; after the respawn it digs in about 750 ms with START and STOP.
  - The log line, once per respawn with any effect, none without. All three fail on develop.
  - The held-slot line (soak 20): logged once, at window 0, with the hotbar, or after 2 s with the client's view.
- `respawn-held-slot-e2e.test.js` (soak 20, the fake server), through `initBot` and mineflayer's real `equip` and `placeBlock`:
  - with no slot selected yet, a respawn sends nothing;
  - cobblestone in slot 40 is placed;
  - a death's respawn puts the kept cobblestone back in slot 40, a stick in slot 36, and sets the server's held slot to 0. The client sends slot 4 again, the line shows the hotbar, `equip` sends nothing, and the place works;
  - a dimension change sends the same slot once and changes nothing.
  - On develop's mineflayer the place after the death fails, with the server holding slot 0 and the stack unchanged at 7 (the test's message says so).
- `attack-counts.test.js`: only `bettercombat` payloads and `use_entity` attacks are counted, and every packet still goes out; the minute line only on a change; death and end always, zeros included; the end stops the timer; with the real wrapper (`bc_attack` off) one `bot.attack` is one `use_entity` packet and one vanilla call.
  - `e2e-initbot.test.js` sends `entity_effect` (Mining Fatigue IV) and `respawn` over the wire through `initBot`: the effects are empty and the line names them; one `bot.attack` counts one `use_entity`, and the quit prints the end line.
- `stack-sizes.test.js` (soak 15, N1): the dump's sizes (dirt piles 256, dirt 128, sticks 256, the crude axe 1) reach an extended registry by name, id and array, and minecraft-data's shared entries keep 64; an unextended registry is refused; prismarine-windows' predictions of the soak 15 clicks (cases A, B, C) are the client's wrong ones with 64 and the server's with the dump; a stack-1 modded tool swaps instead of merging. `e2e-initbot.test.js` checks through `initBot` that `bot.registry` and the inventory's items carry the sizes (dirt piles 256, sticks 256, the crude axe 1).
- `click-diagnostics.test.js` (soak 15, N2): a rejected click gives one line with the client's view before it and the server's resend after it (slot, cursor, grid); an accepted click gives none; no resend and no cursor packet are said; an unrecorded click, another window, and the 50-line cap. #618 review 2: through mineflayer's real `bot.clickWindow` (its inventory plugin on a fake 1.12 client), the click is written before mineflayer applies it, so a rejected click's line has the view it was built on; review 3: both timers are `unref`'d.
- `dig-refused.test.js` (soak 15): on mineflayer's real digging plugin with the rule from the dump, the soak 15 trap (planks in hand, the stone pickaxe in the off hand) logs where the pickaxe is and its 600 ms, once per block and position, and rethrows; tools in the grid, main inventory, hotbar and on the cursor; other errors pass with no line; the 100-line cap and its notice (#618 review 1); the `(default class)` label (review 4). `e2e-initbot.test.js` digs the stone below through `initBot` and checks the line.
- `click-replay-e2e.test.js` (the fake server, item (c)): through `initBot` and mineflayer's real `bot.clickWindow`, soak 15's cases A, B and C with #618's sizes (all accepted, the views agree) and with the registry's old 64 (accepted, the views part silently, the next click on the phantom stack rejected, and the `click rejected:` line); the 2×2 grid returned on a close of window 0 (onto the held stack); a cursor stack dropped by the close with no packet (a phantom on the client); #619's `returnGrid` after a craft rejected part-way leaving no phantom and dropping nothing; a number-key swap predicted right, and with a stack on the cursor predicted wrong. A second test (the windows patch): a split stack and the one-by-one right-clicks of `deposit`/`withdraw` have the dump's size on the client, and the views agree; it fails with `prismarine-windows(bot.version)`. A third (#633 review 2): mineflayer's real `openContainer`, `deposit` of 30 of 40 dirt piles and `withdraw` of 20 through a chest window: one stack of 30, then 10, in the chest on both sides, the player's slots matching, no rejection; with `prismarine-windows(bot.version)` the deposit's one-by-one right-clicks fill 27 one-item slots and stop with `destination full`.
- `dig-e2e.test.js` (the fake server): through `initBot` and mineflayer's real `bot.dig`: the soak 15 trap (the pickaxe in the off hand, then on the cursor: refused with no packet, the `dig refused:` line); a normal dig broken at the STOP; the client holding the pickaxe while the server's held slot has planks (the client predicts air, the server sends the stone back and holds its delayed-destroy slot); an ABORT (the block sent back); the held delayed-destroy slot: a later early STOP on another block ignored while it is held, and the held block broken once the server's held item is the pickaxe; an early STOP with Mining Fatigue on the server only (sent back, then broken by the delayed destroy at about 2 s); soak 14's respawns (a death drops Mining Fatigue IV, a dimension change keeps the resent effect).
- `dig-click-e2e.test.js` (the fake server with its tick, soak 17): through `initBot`, mineflayer and skills' real `equipToHand`: a dig with the stone pickaxe, at once a mode-2 equip of the block in slot 31 (the pickaxe goes there), then the off-hand equip of the pickaxe (a mode-0 click on slot 31). No click is rejected, the swap runs in a later server tick than the STOP, and the client has the server's damage; the same with a `multi_block_change`; a dig the server never answers holds the next click about 500 ms, and a click with no dig before it is not held. On develop's mineflayer the off-hand equip is rejected, `client … stone_pickaxe:10`, `server … stone_pickaxe:11`.
- `craft-refused.test.js` (soak 16): the `craft refused:` line for another item and for no result, once per bot, and the 50-line cap and its notice; the `craft result` line (soak 18) for a whole and a partial throw, and its own cap.
- `craft-full-e2e.test.js` (soak 18, the fake server; its stack sizes are the pack's StackUp ones): through `initBot` and mineflayer's real `bot.craft`, with slots 9–44 full: 4 of 5 rocks into a cobblestone; the server threw the cobblestone out of the cursor (slot -999), it is in neither inventory, the 5th rock is back in its slot, `craftResultDropped` has the fields above, and one `craft result` line is logged; with a cobblestone stack that has room it joins that stack and there is no line; planks x4 with a planks stack 2 short of full puts 2 into it, throws 2, and the line says so. On develop's mineflayer the cobblestone is thrown the same way and no event comes.
- `craft-guard-e2e.test.js` (soak 16, the fake server; its recipes are matched first to last, the stick wall registered before planks from sticks): through `initBot` and mineflayer's real `bot.craft`, with the client's recipes built in the test (not the installed RotN recipes, which no longer offer planks from sticks after #639): planks from 9 sticks is refused with no click on slot 0, the 9 sticks come back with the table's close and nothing is dropped (without the patch: the click rejected, 9 sticks used up, the stick wall dropped), and the line is logged; the stick wall's recipe is crafted; a recipe that says 2 where the server makes 1 takes the server's 1 (accepted); a 2×2 grid with no server recipe throws after about 500 ms, and `returnGrid` gives the sticks back. A second test (#638 review 2): `bot.craft(recipe, 2)` makes 2 stick walls in one window (18 sticks, two result clicks, no rejection); when the server's result changes after the first craft (`maxUses: 1`), the first is taken and the second refused with no click, its 9 sticks back with the table's close.
- `prismarine-auth-patch.test.js`: the real patched methods, with stubbed fetch, caches and MSAL, and fake tokens. Each reduced output is checked exactly and has nothing token-like. All 7 tests fail against stock 3.1.1.
- `auth-diagnostics.test.js`: the real `fetchProfile` with a stubbed fetch (429, a network error, a 2xx with `error`). The line has the status and class, and nothing token-like, no body text and no address; the error is rethrown unchanged.
- `driver-exit.test.js`: the exit decision and the logging before join.
  - One case per class: Xbox 401 and 403, profile 401 and 404 exit 3; 5xx, 429, network, timeout and connect refused exit 1.
  - A body with an `eyJ…` value never reaches the output from either handler.
  - The real driver, with prismarine-auth failing offline through `test/fake-auth-failure.mjs`: no fake token, body or address in stdout or stderr, plus the right exit code. An auth-guard refusal exits 3.
- `auth-guard.test.js` and `initbot-auth.test.js`: the default `onMsaCode` never prints a fake code or message; the `DEBUG` matching rules; each `initBot` refusal; and `auth: "offline"` without a folder still starts.
- `movement-guard.test.js`: mineflayer's real plugins, physics included, on a fake 1.12.2 client, wired as `initBot` wires them. Without the guard, a NaN explosion knockback makes mineflayer send `position x NaN`. With it, the knockback is used as 0. A server position, or the bot's own `entity_teleport`, with a non-finite field keeps the current value. A poisoned state (NaN velocity, an Infinity or 4E7 coordinate, NaN pitch) is repaired, and nothing bad is sent. After each recovery the bot walks again: more than 0.5 blocks, with good movement packets. Before any good state, the repair uses the server's absolute position, never (0, 0, 0). With none, packets are held back until one arrives. A bad packet is dropped, and each kind is logged once. A movement kick writes the trace once. `e2e-initbot.test.js` repeats the explosion case through the real `initBot`. The server never receives a non-finite position. The bot then walks more than 1.5 blocks, and the server sees it. The capture has the `movement_trace`.
- Capture redaction and limits, kick classification and the restart policy, the movement throttle, the token-folder checks, and the connect and env logic.
- `g1-driver.test.js`: the driver as a subprocess against the fake Forge server, with the runner's allowlisted environment: hello exactly once, echo, a 3-block walk, a clean stop, a redacted capture, exit 3 without a token-cache folder or host, and exit 1 with `beforeJoin` when the connect is refused.
- `e2e-initbot.test.js`: Mindcraft's real `initBot` against an in-process fake Forge server on 127.0.0.1. The run covers the status ping, tagHost, the handshake, Join Game, a REID chunk, inventory and effects, chat both ways, walking, and the capture. The state-id remap is tested through `initBot` with rotn-data's real `stateMetaRemap()` over its mini-dump fixture, because the 3.3.4 dump has no table yet. A renamed method or field therefore fails this test.
  - The fake server also syncs `minecraft:double_plant` and sends G2 batch 4's real section and a `block_change`.
  - Upper halves read as meta 10 through both the chunk-load and the block-update paths.
  - The login line says `active`.

## Known limits (next brief items)

- **nmp protocol cache and shared protocol object.** One bot per process, which is how Mindcraft runs, is fine. Two effects follow from nmp 1.x internals:
  - nmp caches compiled protocols by state, direction and version only, not by `customPackets`. The first play-state client for 1.12.2 in a process fixes the overrides for that process.
  - nmp's `createProtocol` calls lodash `merge(mcData.protocol, customPackets['1.12'])`. That **mutates the shared `minecraft-data` 1.12.2 protocol object in place**, and every `require('minecraft-data')('1.12.2')` in the process returns that same object. After the first Forge connection, `bot.registry.protocol` and any later vanilla or non-REID 1.12.2 client in the same process see the Forge and REID types. A process that needs both must run them in separate processes.
- **Registry properties.** Modded blocks, items, entities and biomes have names but default properties (below) until rotn-data's dump supplies them through `extendRegistry(..., { properties })`. Until then a modded block's hardness and drops are unknown. Collision shapes come from the dump already (above).
- **FML EntitySpawn names.** Mod mobs spawned with FML EntitySpawn go into `bot.entities` (below), named from rotn-data's mod-local entity table. Their size is still 0 × 0 until rotn-data's properties supply it.
- **Chunk bit widths.** Handled by `patches/prismarine-chunk+1.41.0.patch`:
  - Reads: a global-palette section is read at the width the packet states.
  - Writes: mineflayer applies `block_change` and `multi_block_change` locally. A section widens its data array whenever a state id needs more bits, and a section that leaves its palette uses at least the width of its widest id, so wide ids are never cut to 13 bits.
  - `new Chunk({ maxBitsPerBlock })` can seed a wider starting width. mineflayer does not pass it yet, which is fine because sections widen on write.
- **`ChunkColumn.dump()`** writes biomes back as REID VarInts when they were read that way, or when an id is over 255. Readers of dumps, such as prismarine-viewer or a world saver, therefore get the real biome ids. The viewer stays off anyway (`render_bot_view: false` in `settings.js`) until it is tested against RotN chunks.
- **Book channels.** mineflayer's `MC|BEdit`/`MC|BSign` plugin channels still use the vanilla `slot` type. That only matters for writing books.
