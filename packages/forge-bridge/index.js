// @mindcraft-rotn/forge-bridge: Forge 1.12.2 (FML protocol 2) client plugin for
// node-minecraft-protocol, aware of RoughlyEnoughIDs. See README.md and ADR 0003.

export { attachForgeBridge, FML_TAG, DROPPABLE_ON_PARSE_ERROR } from './src/bridge.js';
export { createForgeConnect } from './src/connect.js';
export { ClientHandshake, ClientState, CORE_CHANNELS } from './src/handshake.js';
export * as fmlhs from './src/fml-hs.js';
export * as channels from './src/channels.js';
export { RegistrySnapshot } from './src/registries.js';
export { modListFromPing, loadModListFile, hasReid, findMod, diffModLists, REID_MODID } from './src/modlist.js';
export { buildCustomPackets, slotType, assertPristineProtocol, createTypeReader, reidEffectIdFromTail, triumphTypes, OPAQUE_PACKET_TYPE } from './src/reid.js';
export { classifyKick, classifySocketError, chatToText, createRestartPolicy, EXIT } from './src/kicks.js';
export { CaptureWriter, readCapture, redactBuffer } from './src/capture.js';
export { throttleMovement, mergeMovement } from './src/movement-throttle.js';
export { attachMovementGuard, movementProblem, GUARDED_PACKETS, MAX_COORD } from './src/movement-guard.js';
export { attachVelocityCompat, normalizeVelocityFields, VELOCITY_PACKETS } from './src/velocity-compat.js';
export { installStackUpType, readStackUpCount, writeStackUpCount, sizeOfStackUpCount, STACKUP_MODID, STACKUP_VERSION, STACKUP_MARKER, STACKUP_COUNT_TYPE } from './src/stackup.js';
export { forgeOptionsFromEnv, placeBlockTimeout } from './src/env.js';
export { assertMicrosoftAuthSafe, quietMsaCodeHandler, debugValueEnables, patternMayEnablePrefix, PRISMARINE_AUTH_DEBUG_NAMESPACE } from './src/auth-guard.js';
export { instrumentProfileFetch, describeProfileFetchError, formatProfileFetchFailure, lastProfileFetchFailure, classifyBeforeJoinError, formatBeforeJoinError, PERMANENT_AUTH_STATUSES, PERMANENT_XSTS_XERRS, attachBotErrorLogger } from './src/auth-diagnostics.js';
export { assertOutsideGitWorkTrees, prepareSecretFolder, findGitWorkTree, realLocation } from './src/secret-folder.js';
export { decideAgentExit, readExitReason, writeExitReason, recordAgentExit, createRequestedRestartGuard, createCrashLoopGuard, crashSignature, attachSpawnTimeoutReason, SPAWN_TIMEOUT_CATEGORY, REQUESTED_RESTART } from './src/exit-contract.js';
export { extendRegistry, applyProperties } from './src/registry-extension.js';
export { applyCollisionShapes, dumpShapesByMeta, validateCollisionOverrides, loadCollisionOverrides, hazardBlockIds, partialHazardBlockIds, liquidBlockIds, stateHazard, DYNAMIC_LEAVES_BOX, HAZARD_KINDS } from './src/collision.js';
export { attachDigTime, installDigTime, forgeDigTime, dumpDigSources, believableZero, pickState, originalDigTime, TICK_MS as DIG_TICK_MS } from './src/dig-time.js';
export { HORDES_CHANNEL, HORDES_DISC, HORDE_START_KEY, HORDE_END_KEY, decodeHordes, hordeEvent, attachHordeEvents } from './src/hordes.js';
export { spawnFmlEntity, attachFmlEntities, fmlEntityName, fmlEntityTable, looksLiving, LIVING_METADATA } from './src/fml-entities.js';
export { requireRotnData, rotnDataRefusal, ROTN_DATA_CATEGORY } from './src/rotn-data-required.js';
export { METADATA_SERIALIZER_TYPES, METADATA_SERIALIZER_CLASSES, rotnMetadataSerializers, metadataSerializersFromDump } from './src/reid.js';
export { buildStateIdRemap, attachStateIdRemap, stateIdRemapStatus } from './src/state-remap.js';
export { installGracefulQuit, GRACEFUL_STOP_SIGNALS, STOP_SIGNAL_CATEGORY } from './src/graceful-quit.js';
export { installBetterCombatAttack, encodeMainhandAttack, decodeMainhandAttack, bcCooldownTicks, bcReach, bcAttackSetting, attributeValue, isBcWeaponName, ticksForSpeed, reachDistance, UNKNOWN_SPEED_TICKS, BC_MODID, BC_CHANNEL, BC_DISC, BC_CONFIG } from './src/bettercombat.js';
export { attachAttackCounts, attackCountsLine, ATTACK_COUNTS_EVERY_MS, ATTACK_COUNTS_STATUS } from './src/attack-counts.js';
export { callerOf, attachPvpCallers, pvpCallerFor, targetName, ATTACK_WRAPPERS, PVP_CALLERS_KEPT } from './src/attack-caller.js';
export { attachRespawnEffectsLog, effectList, hotbarList, heldSlotLine, HELD_SLOT_WINDOW_MS } from './src/respawn-effects.js';
export { applyStackSizes, dumpStackSizes } from './src/stack-sizes.js';
export { attachClickDiagnostics, rejectedClickLine, describeItem, CLICK_DIAG } from './src/click-diagnostics.js';
export { attachDigRefusedLog, digRefusedLine, digRefusedCapLine, slotPlace, DIG_REFUSED } from './src/dig-refused.js';
export { attachCraftRefusedLog, craftRefusedLine, craftRefusedCapLine, craftDroppedLine, craftDroppedCapLine, CRAFT_REFUSED } from './src/craft-refused.js';
