import { Vector3, unsupported, createMigrationWarnings, skipVehicleExplosion, localPickupMigration } from './shared.js';
import { createPlayerVoice } from './voice-client.js';

export const labelLosKey = 'mint:ragemp:labelLos';
export const entityAlphaKey = 'mint:ragemp:entityAlpha';

const radians = value => value * Math.PI / 180;
const degrees = value => value * 180 / Math.PI;
const integer = (value, min, max, name) => {
    if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be ${min} through ${max}`);
    return value;
};
const modelHash = value => typeof value === 'number' ? integer(value, -0x80000000, 0xffffffff, 'Model hash') >>> 0 : value;
const number = (value, min, max, name) => {
    if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(`${name} must be ${min} through ${max}`);
    return value;
};
const boolean = value => { if (typeof value !== 'boolean') throw new TypeError('Expected a boolean'); return value; };
const chatText = value => {
    if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('Chat message must be a string without NUL');
    return value;
};
const playerNameKey = 'mint:ragemp:playerName';
const vehicleHandlingFields = {
    fMass: 'mass', fInitialDragCoeff: 'initialDragCoeff', fDriveBiasFront: 'driveBiasFront',
    nInitialDriveGears: 'initialDriveGears', fInitialDriveForce: 'initialDriveForce', fDriveInertia: 'driveInertia',
    fClutchChangeRateScaleUpShift: 'clutchChangeRateScaleUpShift', fClutchChangeRateScaleDownShift: 'clutchChangeRateScaleDownShift',
    fInitialDriveMaxFlatVel: 'initialDriveMaxFlatVel', fBrakeForce: 'brakeForce', fBrakeBiasFront: 'brakeBiasFront',
    fHandBrakeForce: 'handBrakeForce', fSteeringLock: 'steeringLock', fTractionCurveMax: 'tractionCurveMax',
    fTractionCurveMin: 'tractionCurveMin', fTractionCurveLateral: 'tractionCurveLateral', fTractionSpringDeltaMax: 'tractionSpringDeltaMax',
    fLowSpeedTractionLossMult: 'lowSpeedTractionLossMult', fTractionBiasFront: 'tractionBiasFront', fTractionLossMult: 'tractionLossMult',
    fSuspensionForce: 'suspensionForce', fSuspensionCompDamp: 'suspensionCompDamp', fSuspensionReboundDamp: 'suspensionReboundDamp',
    fSuspensionUpperLimit: 'suspensionUpperLimit', fSuspensionLowerLimit: 'suspensionLowerLimit', fSuspensionRaise: 'suspensionRaise',
    fSuspensionBiasFront: 'suspensionBiasFront', fAntiRollBarForce: 'antiRollBarForce', fAntiRollBarBiasFront: 'antiRollBarBiasFront',
    fRollCentreHeightFront: 'rollCentreHeightFront', fRollCentreHeightRear: 'rollCentreHeightRear',
};
const playerName = value => {
    // Match MiNT's MaxPlayerNameBytes and IsValidPlayerName text bounds.
    if (typeof value !== 'string' || !value || value.startsWith(' ') || value.endsWith(' ')
        || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value) || Buffer.byteLength(value, 'utf8') > 128) {
        throw new TypeError('Player name must contain 1..128 UTF-8 bytes without controls, unpaired surrogates or surrounding spaces');
    }
    return value;
};
const overlayColorType = id => [1, 2, 10].includes(id) ? 1 : [5, 8].includes(id) ? 2 : 0;
const labelScale = value => {
    if (Array.isArray(value)) {
        if (value.length !== 2 || value[0] !== value[1]) throw new TypeError('MiNT labels require a uniform [x, y] scale');
        value = value[0];
    }
    return number(value, 0.01, 100, 'Label scale');
};
const xyz = value => { const { x, y, z } = new Vector3(value); return { x, y, z }; };
const rotation = (value, convert) => {
    const v = new Vector3(value);
    return { x: convert(v.x), y: convert(v.y), z: convert(v.z) };
};
const classes = {
    players: ['Player', 'LocalPlayer'], vehicles: ['Vehicle', 'LocalVehicle'],
    objects: ['Object', 'LocalObject'], peds: ['Ped', 'LocalPed'],
    blips: ['Blip', 'PointBlip', 'RadiusBlip', 'AreaBlip'], markers: ['Marker'],
    checkpoints: ['Checkpoint'], labels: ['TextLabel'],
    colshapes: ['Colshape', 'ColshapeSphere', 'ColshapeCylinder', 'ColshapeCircle', 'ColshapeCuboid', 'ColshapeRectangle'],
    pickups: ['Pickup'],
};
const types = { players: 'player', vehicles: 'vehicle', objects: 'object', peds: 'ped', blips: 'blip',
    markers: 'marker', checkpoints: 'checkpoint', labels: 'textlabel', colshapes: 'colshape', pickups: 'pickup' };

// Share direct adapters across wrappers. Each group only accepts receivers
// registered for that group. Their dispatchers resolve the live GTA handle.
function clientMethods(label, bindings) {
    const calls = new WeakMap();
    const methods = {};
    for (const [method, name] of Object.entries(bindings)) {
        methods[method] = function (...args) {
            const call = calls.get(this);
            if (!call) throw new TypeError('Expected a client ' + label);
            return call(name, args, method);
        };
    }
    return { methods, calls };
}

const clientEntity = clientMethods('entity', {
    doesBelongToThisScript: 'doesEntityBelongToThisScript', doesHaveDrawable: 'doesEntityHaveDrawable',
    doesHavePhysics: 'doesEntityHavePhysics', forceAiAndAnimationUpdate: 'forceEntityAiAndAnimationUpdate',
    getAnimTotalTime: 'getEntityAnimTotalTime', getForwardX: 'getEntityForwardX', getForwardY: 'getEntityForwardY',
    getHeight: 'getEntityHeight', getHeightAboveGround: 'getEntityHeightAboveGround',
    getLastMaterialHitBy: 'getLastMaterialHitByEntity', getMaxHealth: 'getEntityMaxHealth',
    getObjectIndexFromIndex: 'getObjectIndexFromEntityIndex', getPedIndexFromIndex: 'getPedIndexFromEntityIndex',
    getPopulationType: 'getEntityPopulationType', getSubmergedLevel: 'getEntitySubmergedLevel',
    getType: 'getEntityType', getUprightValue: 'getEntityUprightValue',
    getVehicleIndexFromIndex: 'getVehicleIndexFromEntityIndex', hasAnimEventFired: 'hasAnimEventFired',
    hasAnimFinished: 'hasEntityAnimFinished', hasBeenDamagedBy: 'hasEntityBeenDamagedByEntity',
    hasBeenDamagedByAnyObject: 'hasEntityBeenDamagedByAnyObject',
    hasBeenDamagedByAnyPed: 'hasEntityBeenDamagedByAnyPed',
    hasBeenDamagedByAnyVehicle: 'hasEntityBeenDamagedByAnyVehicle', hasClearLosTo: 'hasEntityClearLosToEntity',
    hasClearLosToInFront: 'hasEntityClearLosToEntityInFront',
    hasCollidedWithAnything: 'hasEntityCollidedWithAnything',
    hasCollisionLoadedAround: 'hasCollisionLoadedAroundEntity', isAMission: 'isEntityAMissionEntity',
    isAnObject: 'isEntityAnObject', isAPed: 'isEntityAPed', isAt: 'isEntityAtEntity', isAtCoord: 'isEntityAtCoord',
    isAVehicle: 'isEntityAVehicle', isCollisonDisabled: 'getEntityCollisionDisabled',
    isInAngledArea: 'isEntityInAngledArea', isInArea: 'isEntityInArea', isInZone: 'isEntityInZone',
    isOccluded: 'isEntityOccluded', isOnScreen: 'isEntityOnScreen', isStatic: 'isEntityStatic',
    isTouching: 'isEntityTouchingEntity', isTouchingModel: 'isEntityTouchingModel', isUpright: 'isEntityUpright',
    isUpsidedown: 'isEntityUpsidedown', isVisible: 'isEntityVisible', isVisibleToScript: 'isEntityVisibleToScript',
    isWaitingForWorldCollision: 'isEntityWaitingForWorldCollision', setAlwaysPrerender: 'setEntityAlwaysPrerender',
    setHasGravity: 'setEntityHasGravity', setIsTargetPriority: 'setEntityIsTargetPriority',
    setLights: 'setEntityLights', setMotionBlur: 'setEntityMotionBlur', setQuaternion: 'setEntityQuaternion',
    setRecordsCollisions: 'setEntityRecordsCollisions', setRenderScorched: 'setEntityRenderScorched',
    stopSynchronizedAnim: 'stopSynchronizedEntityAnim',
});

const clientPed = clientMethods('ped', {
    applyBlood: 'applyPedBlood', applyDamageDecal: 'applyPedDamageDecal', applyDamagePack: 'applyPedDamagePack',
    canInCombatSeeTarget: 'canPedInCombatSeeTarget', canKnockOffVehicle: 'canKnockPedOffVehicle',
    canRagdoll: 'canPedRagdoll', clearAlternateMovementAnim: 'clearPedAlternateMovementAnim',
    clearBloodDamage: 'clearPedBloodDamage', clearBloodDamageByZone: 'clearPedBloodDamageByZone',
    clearDamageDecalByZone: 'clearPedDamageDecalByZone',
    clearDriveByClipsetOverride: 'clearPedDriveByClipsetOverride',
    clearDrivebyTaskUnderneathDrivingTask: 'clearDrivebyTaskUnderneathDrivingTask', clearWetness: 'clearPedWetness',
    forceToOpenParachute: 'forcePedToOpenParachute', getAccuracy: 'getPedAccuracy', getAlertness: 'getPedAlertness',
    getCauseOfDeath: 'getPedCauseOfDeath', getCombatMovement: 'getPedCombatMovement',
    getCombatRange: 'getPedCombatRange', getDecorationsState: 'getPedDecorationsState',
    getDesiredMoveBlendRatio: 'getPedDesiredMoveBlendRatio', getEnveffScale: 'getPedEnveffScale',
    getGroupIndex: 'getPedGroupIndex', getIsTaskActive: 'getIsTaskActive', getJackTarget: 'getJackTarget',
    getMaxHealth: 'getPedMaxHealth', getMeleeTargetFor: 'getMeleeTargetForPed',
    getParachuteLandingType: 'getPedParachuteLandingType', getParachuteState: 'getPedParachuteState',
    getPhoneGestureAnimCurrentTime: 'getPhoneGestureAnimCurrentTime',
    getPhoneGestureAnimTotalTime: 'getPhoneGestureAnimTotalTime', getRagdollBoneIndex: 'getPedRagdollBoneIndex',
    getRelationshipGroupDefaultHash: 'getPedRelationshipGroupDefaultHash',
    getRelationshipGroupHash: 'getPedRelationshipGroupHash', getResetFlag: 'getPedResetFlag',
    getScriptTaskStatus: 'getScriptTaskStatus', getSeatIsTryingToEnter: 'getSeatPedIsTryingToEnter',
    getSequenceProgress: 'getSequenceProgress', getsJacker: 'getPedsJacker', getSourceOfDeath: 'getPedSourceOfDeath',
    getTimeOfDeath: 'getPedTimeOfDeath', getType: 'getPedType', getVehicleIsIn: 'getVehiclePedIsIn',
    getVehicleIsUsing: 'getVehiclePedIsUsing', giveHelmet: 'givePedHelmet',
    hasHeadBlendFinished: 'hasPedHeadBlendFinished', isAimingFromCover: 'isPedAimingFromCover',
    isBeingJacked: 'isPedBeingJacked', isBeingStealthKilled: 'isPedBeingStealthKilled',
    isBeingStunned: 'isPedBeingStunned', isConversationDead: 'isConversationPedDead', isCuffed: 'isPedCuffed',
    isDeadOrDying: 'isPedDeadOrDying', isDoingDriveby: 'isPedDoingDriveby',
    isDrivebyTaskUnderneathDrivingTask: 'isDrivebyTaskUnderneathDrivingTask', isFacingPed: 'isPedFacingPed',
    isFleeing: 'isPedFleeing', isGettingUp: 'isPedGettingUp', isGoingIntoCover: 'isPedGoingIntoCover',
    isGroupMember: 'isPedGroupMember', isHangingOnToVehicle: 'isPedHangingOnToVehicle',
    isHeadtracking: 'isPedHeadtrackingEntity', isHeadtrackingPed: 'isPedHeadtrackingPed', isHuman: 'isPedHuman',
    isHurt: 'isPedHurt', isInAnyBoat: 'isPedInAnyBoat', isInAnyHeli: 'isPedInAnyHeli',
    isInAnyPlane: 'isPedInAnyPlane', isInAnyPoliceVehicle: 'isPedInAnyPoliceVehicle', isInAnySub: 'isPedInAnySub',
    isInAnyTaxi: 'isPedInAnyTaxi', isInAnyTrain: 'isPedInAnyTrain', isInCombat: 'isPedInCombat',
    isInCoverFacingLeft: 'isPedInCoverFacingLeft', isInFlyingVehicle: 'isPedInFlyingVehicle',
    isInGroup: 'isPedInGroup', isInModel: 'isPedInModel', isInParachuteFreeFall: 'isPedInParachuteFreeFall',
    isInVehicle: 'isPedInVehicle', isInWrithe: 'isPedInWrithe', isJacking: 'isPedJacking',
    isJumpingOutOfVehicle: 'isPedJumpingOutOfVehicle', isMale: 'isPedMale', isModel: 'isPedModel',
    isMountedWeaponTaskUnderneathDrivingTask: 'isMountedWeaponTaskUnderneathDrivingTask',
    isMoveBlendRatioRunning: 'isMoveBlendRatioRunning', isMoveBlendRatioSprinting: 'isMoveBlendRatioSprinting',
    isMoveBlendRatioStill: 'isMoveBlendRatioStill', isMoveBlendRatioWalking: 'isMoveBlendRatioWalking',
    isOnFoot: 'isPedOnFoot', isOnMount: 'isPedOnMount', isOnSpecificVehicle: 'isPedOnSpecificVehicle',
    isOnVehicle: 'isPedOnVehicle', isPerformingStealthKill: 'isPedPerformingStealthKill',
    isPlantingBomb: 'isPedPlantingBomb', isPlayingPhoneGestureAnim: 'isPlayingPhoneGestureAnim',
    isProne: 'isPedProne', isRagdoll: 'isPedRagdoll', isReloading: 'isPedReloading',
    isRunningArrestTask: 'isPedRunningArrestTask', isRunningMobilePhoneTask: 'isPedRunningMobilePhoneTask',
    isRunningRagdollTask: 'isPedRunningRagdollTask',
    isScriptedScenarioUsingConditionalAnim: 'isScriptedScenarioPedUsingConditionalAnim',
    isShootingInArea: 'isPedShootingInArea', isSittingInVehicle: 'isPedSittingInVehicle', isStill: 'isPedStill',
    isStopped: 'isPedStopped', isStrafing: 'isPedStrafing', isTracked: 'isPedTracked',
    isTrackedVisible: 'isTrackedPedVisible', isTryingToEnterALockedVehicle: 'isPedTryingToEnterALockedVehicle',
    isUsingActionMode: 'isPedUsingActionMode', isUsingAnyScenario: 'isPedUsingAnyScenario',
    isUsingScenario: 'isPedUsingScenario', isWearingHelmet: 'isPedWearingHelmet', knockOffProp: 'knockOffPedProp',
    playAnimOnRunningScenario: 'playAnimOnRunningScenario', removeDefensiveArea: 'removePedDefensiveArea',
    removeFromGroup: 'removePedFromGroup', removeHelmet: 'removePedHelmet',
    removePreferredCoverSet: 'removePedPreferredCoverSet', resetInVehicleContext: 'resetPedInVehicleContext',
    resetLastVehicle: 'resetPedLastVehicle', resetRagdollTimer: 'resetPedRagdollTimer',
    resetVisibleDamage: 'resetPedVisibleDamage', resetWeaponMovementClipset: 'resetPedWeaponMovementClipset',
    setAccuracy: 'setPedAccuracy', setAlertness: 'setPedAlertness', setAllowedToDuck: 'setPedAllowedToDuck',
    setAlternateMovementAnim: 'setPedAlternateMovementAnim', setAngledDefensiveArea: 'setPedAngledDefensiveArea',
    setAsGroupLeader: 'setPedAsGroupLeader', setAsGroupMember: 'setPedAsGroupMember',
    setBoundsOrientation: 'setPedBoundsOrientation', setCanArmIk: 'setPedCanArmIk',
    setCanBeDraggedOut: 'setPedCanBeDraggedOut', setCanBeKnockedOffVehicle: 'setPedCanBeKnockedOffVehicle',
    setCanCowerInCover: 'setPedCanCowerInCover', setCanEvasiveDive: 'setPedCanEvasiveDive',
    setCanHeadIk: 'setPedCanHeadIk', setCanLegIk: 'setPedCanLegIk', setCanPeekInCover: 'setPedCanPeekInCover',
    setCanPlayAmbientAnims: 'setPedCanPlayAmbientAnims', setCanPlayAmbientBaseAnims: 'setPedCanPlayAmbientBaseAnims',
    setCanPlayGestureAnims: 'setPedCanPlayGestureAnims', setCanPlayVisemeAnims: 'setPedCanPlayVisemeAnims',
    setCanSmashGlass: 'setPedCanSmashGlass', setCanSwitchWeapon: 'setPedCanSwitchWeapon',
    setCanTeleportToGroupLeader: 'setPedCanTeleportToGroupLeader', setCanTorsoIk: 'setPedCanTorsoIk',
    setCanUseAutoConversationLookat: 'setPedCanUseAutoConversationLookat', setCombatFloat: 'setCombatFloat',
    setCombatRange: 'setPedCombatRange', setCowerHash: 'setPedCowerHash',
    setDefensiveAreaAttachedToPed: 'setPedDefensiveAreaAttachedToPed',
    setDefensiveAreaDirection: 'setPedDefensiveAreaDirection', setDesiredHeading: 'setPedDesiredHeading',
    setDesiredMoveBlendRatio: 'setPedDesiredMoveBlendRatio',
    setDriveByClipsetOverride: 'setPedDriveByClipsetOverride', setDriverAbility: 'setDriverAbility',
    setDriverAggressiveness: 'setDriverAggressiveness', setDriveTaskCruiseSpeed: 'setDriveTaskCruiseSpeed',
    setDriveTaskDrivingStyle: 'setDriveTaskDrivingStyle', setDucking: 'setPedDucking',
    setEnableBoundAnkles: 'setEnableBoundAnkles', setEnableEnveffScale: 'setEnablePedEnveffScale',
    setEnableScuba: 'setEnableScuba', setEnveffScale: 'setPedEnveffScale',
    setFacialIdleAnimOverride: 'setFacialIdleAnimOverride',
    setGeneratesDeadBodyEvents: 'setPedGeneratesDeadBodyEvents',
    setGetOutUpsideDownVehicle: 'setPedGetOutUpsideDownVehicle',
    setGroupMemberPassengerIndex: 'setPedGroupMemberPassengerIndex', setHearingRange: 'setPedHearingRange',
    setHelmet: 'setPedHelmet', setHelmetFlag: 'setPedHelmetFlag', setHelmetTextureIndex: 'setPedHelmetTextureIndex',
    setIdRange: 'setPedIdRange', setInVehicleContext: 'setPedInVehicleContext', setKeepTask: 'setPedKeepTask',
    setLegIkMode: 'setPedLegIkMode', setLodMultiplier: 'setPedLodMultiplier',
    setMaxMoveBlendRatio: 'setPedMaxMoveBlendRatio', setMaxTimeInWater: 'setPedMaxTimeInWater',
    setMaxTimeUnderwater: 'setPedMaxTimeUnderwater', setMinGroundTimeForStungun: 'setPedMinGroundTimeForStungun',
    setMinMoveBlendRatio: 'setPedMinMoveBlendRatio', setMotionBlur: 'setPedMotionBlur',
    setMoveAnimsBlendOut: 'setPedMoveAnimsBlendOut', setNeverLeavesGroup: 'setPedNeverLeavesGroup',
    setParachuteTaskTarget: 'setParachuteTaskTarget', setParachuteTaskThrust: 'setParachuteTaskThrust',
    setParachuteTintIndex: 'setPedParachuteTintIndex', setPathAvoidFire: 'setPedPathAvoidFire',
    setPathCanDropFromHeight: 'setPedPathCanDropFromHeight', setPathCanUseClimbovers: 'setPedPathCanUseClimbovers',
    setPathCanUseLadders: 'setPedPathCanUseLadders', setPathPreferToAvoidWater: 'setPedPathPreferToAvoidWater',
    setPlaysHeadOnHornAnimWhenDiesInVehicle: 'setPedPlaysHeadOnHornAnimWhenDiesInVehicle',
    setPrimaryLookat: 'setPedPrimaryLookat', setRagdollFlag: 'setRagdollBlockingFlags',
    setRagdollForceFall: 'setPedRagdollForceFall',
    setRandomProps: 'setPedRandomProps', setRelationshipGroupDefaultHash: 'setPedRelationshipGroupDefaultHash',
    setResetFlag: 'setPedResetFlag', setResetRagdollFlag: 'clearRagdollBlockingFlags',
    setScriptedAnimSeatOffset: 'setScriptedAnimSeatOffset',
    setSeeingRange: 'setPedSeeingRange', setSphereDefensiveArea: 'setPedSphereDefensiveArea',
    setStayInVehicleWhenJacked: 'setPedStayInVehicleWhenJacked', setStealthMovement: 'setPedStealthMovement',
    setSteersAroundObjects: 'setPedSteersAroundObjects', setSteersAroundPeds: 'setPedSteersAroundPeds',
    setSteersAroundVehicles: 'setPedSteersAroundVehicles', setSweat: 'setPedSweat',
    setTargetLossResponse: 'setPedTargetLossResponse',
    setTaskVehicleChaseBehaviorFlag: 'setTaskVehicleChaseBehaviorFlag',
    setTaskVehicleChaseIdealPursuitDistance: 'setTaskVehicleChaseIdealPursuitDistance',
    setToInformRespectedFriends: 'setPedToInformRespectedFriends', setToLoadCover: 'setPedToLoadCover',
    setVisualFieldCenterAngle: 'setPedVisualFieldCenterAngle', setVisualFieldMaxAngle: 'setPedVisualFieldMaxAngle',
    setVisualFieldMaxElevationAngle: 'setPedVisualFieldMaxElevationAngle',
    setVisualFieldMinAngle: 'setPedVisualFieldMinAngle',
    setVisualFieldMinElevationAngle: 'setPedVisualFieldMinElevationAngle',
    setVisualFieldPeripheralRange: 'setPedVisualFieldPeripheralRange',
    setWeaponMovementClipset: 'setPedWeaponMovementClipset',
    setWetnessEnabledThisFrame: 'setPedWetnessEnabledThisFrame', setWetnessHeight: 'setPedWetnessHeight',
    taskAchieveHeading: 'taskAchieveHeading', taskAimGunAt: 'taskAimGunAtEntity',
    taskAimGunAtCoord: 'taskAimGunAtCoord', taskAimGunScripted: 'taskAimGunScripted',
    taskClearLookAt: 'taskClearLookAt', taskClimb: 'taskClimb', taskCower: 'taskCower',
    taskFollowNavMeshToCoordAdvanced: 'taskFollowNavMeshToCoordAdvanced',
    taskFollowPointRoute: 'taskFollowPointRoute', taskForceMotionState: 'taskForceMotionState',
    taskGetOffBoat: 'taskGetOffBoat', taskHeliChase: 'taskHeliChase', taskLookAt: 'taskLookAtEntity',
    taskParachuteToTarget: 'taskParachuteToTarget', taskPause: 'taskPause',
    taskPerformSequence: 'taskPerformSequence', taskRappelFromHeli: 'taskRappelFromHeli',
    taskReactAndFlee: 'taskReactAndFleePed', taskReloadWeapon: 'taskReloadWeapon',
    taskSeekCoverFrom: 'taskSeekCoverFromPed',
    taskSetBlockingOfNonTemporaryEvents: 'taskSetBlockingOfNonTemporaryEvents',
    taskSetDecisionMaker: 'taskSetDecisionMaker', taskShockingEventReact: 'taskShockingEventReact',
    taskSmartFleeCoord: 'taskSmartFleeCoord', taskStandGuard: 'taskStandGuard', taskStandStill: 'taskStandStill',
    taskStayInCover: 'taskStayInCover', taskUseMobilePhoneTimed: 'taskUseMobilePhoneTimed',
    taskVehicleAimAt: 'taskVehicleAimAtPed', taskVehicleChase: 'taskVehicleChase',
    taskVehicleDriveWander: 'taskVehicleDriveWander', taskVehicleEscort: 'taskVehicleEscort',
    taskVehicleFollow: 'taskVehicleFollow', taskVehicleFollowWaypointRecording: 'taskVehicleFollowWaypointRecording',
    taskVehicleGotoNavmesh: 'taskVehicleGotoNavmesh', taskVehicleHeliProtect: 'taskVehicleHeliProtect',
    taskVehicleMissionCoorsTarget: 'taskVehicleMissionCoorsTarget',
    taskVehicleMissionTarget: 'taskVehicleMissionPedTarget', taskVehiclePark: 'taskVehiclePark',
    taskVehicleTempAction: 'taskVehicleTempAction', taskWanderInArea: 'taskWanderInArea',
    updateHeadBlendData: 'updatePedHeadBlendData', updateTaskAimGunScriptedTarget: 'updateTaskAimGunScriptedTarget',
    updateTaskHandsUpDuration: 'updateTaskHandsUpDuration', wasKilledByStealth: 'wasPedKilledByStealth',
    wasKilledByTakedown: 'wasPedKilledByTakedown', wasSkeletonUpdated: 'wasPedSkeletonUpdated',
});

const clientPlayer = clientMethods('player', {
    clearParachuteModelOverride: 'clearPlayerParachuteModelOverride',
    clearParachutePackModelOverride: 'clearPlayerParachutePackModelOverride',
    clearParachuteVariationOverride: 'clearPlayerParachuteVariationOverride',
    getCurrentStealthNoise: 'getPlayerCurrentStealthNoise', getGroup: 'getPlayerGroup',
    getHasReserveParachute: 'getPlayerHasReserveParachute', getInvincible: 'getPlayerInvincible',
    getSprintStaminaRemaining: 'getPlayerSprintStaminaRemaining',
    getSprintTimeRemaining: 'getPlayerSprintTimeRemaining',
    getUnderwaterTimeRemaining: 'getPlayerUnderwaterTimeRemaining', getWantedLevel: 'getPlayerWantedLevel',
    hasBeenSpottedInStolenVehicle: 'hasPlayerBeenSpottedInStolenVehicle',
    hasDamagedAtLeastOneNonAnimalPed: 'hasPlayerDamagedAtLeastOneNonAnimalPed',
    hasDamagedAtLeastOnePed: 'hasPlayerDamagedAtLeastOnePed', hasLeftTheWorld: 'hasPlayerLeftTheWorld',
    isControlOn: 'isPlayerControlOn', isFreeAiming: 'isPlayerFreeAiming',
    isFreeForAmbientTask: 'isPlayerFreeForAmbientTask', isPlaying: 'isPlayerPlaying',
    isPressingHorn: 'isPlayerPressingHorn', isReadyForCutscene: 'isPlayerReadyForCutscene',
    isRidingTrain: 'isPlayerRidingTrain', isScriptControlOn: 'isPlayerScriptControlOn',
    isTargettingAnything: 'isPlayerTargettingAnything', isWantedLevelGreater: 'isPlayerWantedLevelGreater',
    resetInputGait: 'resetPlayerInputGait', setCanLeaveParachuteSmokeTrail: 'setPlayerCanLeaveParachuteSmokeTrail',
    setCanUseCover: 'setPlayerCanUseCover', setForcedAim: 'setPlayerForcedAim', setForcedZoom: 'setPlayerForcedZoom',
    setForceSkipAimIntro: 'setPlayerForceSkipAimIntro', setLockon: 'setPlayerLockon',
    setLockonRangeOverride: 'setPlayerLockonRangeOverride',
    setMayNotEnterAnyVehicle: 'setPlayerMayNotEnterAnyVehicle',
    setMayOnlyEnterThisVehicle: 'setPlayerMayOnlyEnterThisVehicle', setNoiseMultiplier: 'setPlayerNoiseMultiplier',
    setParachuteModelOverride: 'setPlayerParachuteModelOverride',
    setParachutePackModelOverride: 'setPlayerParachutePackModelOverride',
    setParachutePackTintIndex: 'setPlayerParachutePackTintIndex',
    setParachuteSmokeTrailColor: 'setPlayerParachuteSmokeTrailColor',
    setReserveParachuteTintIndex: 'setPlayerReserveParachuteTintIndex', setSimulateAiming: 'setPlayerSimulateAiming',
    setSneakingNoiseMultiplier: 'setPlayerSneakingNoiseMultiplier', setSprint: 'setPlayerSprint',
    setStealthPerceptionModifier: 'setPlayerStealthPerceptionModifier',
});

const clientObject = clientMethods('object', {
    isVisible: 'isObjectVisible', setPhysicsParams: 'setObjectPhysicsParams', slide: 'slideObject',
});

const clientVehicle = clientMethods('vehicle', {
    addUpsidedownCheck: 'addVehicleUpsidedownCheck', removeUpsidedownCheck: 'removeVehicleUpsidedownCheck',
    doesHaveStuckVehicleCheck: 'doesVehicleHaveStuckVehicleCheck', isStuckOnRoof: 'isVehicleStuckOnRoof',
    isStuckTimerUp: 'isVehicleStuckTimerUp', isStopped: 'isVehicleStopped',
    isStoppedAtTrafficLights: 'isVehicleStoppedAtTrafficLights', isDriveable: 'isVehicleDriveable',
    isBig: 'isBigVehicle', isModel: 'isVehicleModel', isInBurnout: 'isVehicleInBurnout',
    getMaxBreaking: 'getVehicleMaxBraking', getLayoutHash: 'getVehicleLayoutHash',
    getBodyHealth: 'getVehicleBodyHealth', setBodyHealth: 'setVehicleBodyHealth',
    getPetrolTankHealth: 'getVehiclePetrolTankHealth', setPetrolTankHealth: 'setVehiclePetrolTankHealth',
    getCauseOfDestruction: 'getVehicleCauseOfDestruction', setEngineCanDegrade: 'setVehicleEngineCanDegrade',
    setHasStrongAxles: 'setVehicleHasStrongAxles', setStrong: 'setVehicleStrong',
    setFrictionOverride: 'setVehicleFrictionOverride', setGravity: 'setVehicleGravity',
    setBurnout: 'setVehicleBurnout', setHalt: 'bringVehicleToHalt',
    setWheelsCanBreak: 'setVehicleWheelsCanBreak', setWheelsCanBreakOffWhenBlowUp: 'setVehicleWheelsCanBreakOffWhenBlowUp',
    getTyresCanBurst: 'getVehicleTyresCanBurst', isTyreBurst: 'isVehicleTyreBurst',
    setTyreFixed: 'setVehicleTyreFixed', resetWheels: 'resetVehicleWheels',
    isBumperBrokenOff: 'isVehicleBumperBrokenOff', areAllWindowsIntact: 'areAllVehicleWindowsIntact',
    removeWindow: 'removeVehicleWindow', detachWindscreen: 'popOutVehicleWindscreen',
    getWindowTint: 'getVehicleWindowTint', getPlateType: 'getVehiclePlateType',
    doesHaveRoof: 'doesVehicleHaveRoof', isAConvertible: 'isVehicleAConvertible',
    getConvertibleRoofState: 'getConvertibleRoofState', setConvertibleRoof: 'setConvertibleRoof',
    lowerConvertibleRoof: 'lowerConvertibleRoof', raiseConvertibleRoof: 'raiseConvertibleRoof',
    getLastPedInSeat: 'getLastPedInVehicleSeat', getPedUsingDoor: 'getPedUsingVehicleDoor',
    getMaxNumberOfPassengers: 'getVehicleMaxNumberOfPassengers', canShuffleSeat: 'canShuffleSeat',
    setDoorLatched: 'setVehicleDoorLatched', setDoorsShut: 'setVehicleDoorsShut',
    setDoorsLockedForAllPlayers: 'setVehicleDoorsLockedForAllPlayers', setDoorsLockedForTeam: 'setVehicleDoorsLockedForTeam',
    setNeedsToBeHotwired: 'setVehicleNeedsToBeHotwired', setHasBeenOwnedByPlayer: 'setVehicleHasBeenOwnedByPlayer',
    isStolen: 'isVehicleStolen', setIsStolen: 'setVehicleIsStolen', setIsWanted: 'setVehicleIsWanted',
    setIsConsideredByPlayer: 'setVehicleIsConsideredByPlayer', setProvidesCover: 'setVehicleProvidesCover',
    setCanBeUsedByFleeingPeds: 'setVehicleCanBeUsedByFleeingPeds', setCanBeTargetted: 'setVehicleCanBeTargetted',
    setAllowNoPassengersLockon: 'setVehicleAllowNoPassengersLockon',
    startAlarm: 'startVehicleAlarm', setAlarm: 'setVehicleAlarm', isAlarmActivated: 'isVehicleAlarmActivated',
    isSirenSoundOn: 'isVehicleSirenAudioOn', isSearchlightOn: 'isVehicleSearchlightOn',
    setSearchlight: 'setVehicleSearchlight', setBrakeLights: 'setVehicleBrakeLights',
    setFullbeam: 'setVehicleFullbeam', setInteriorLight: 'setVehicleInteriorlight',
    setLightMultiplier: 'setVehicleLightMultiplier', isTaxiLightOn: 'isTaxiLightOn', setTaxiLights: 'setTaxiLights',
    getIsLeftHeadlightDamaged: 'getIsLeftVehicleHeadlightDamaged',
    getIsRightHeadlightDamaged: 'getIsRightVehicleHeadlightDamaged',
    clearCustomPrimaryColour: 'clearVehicleCustomPrimaryColour',
    clearCustomSecondaryColour: 'clearVehicleCustomSecondaryColour',
    getIsPrimaryColourCustom: 'getIsVehiclePrimaryColourCustom',
    getIsSecondaryColourCustom: 'getIsVehicleSecondaryColourCustom',
    getNumberOfColours: 'getNumberOfVehicleColours', getColourCombination: 'getVehicleColourCombination',
    setColourCombination: 'setVehicleColourCombination', setCanRespray: 'setCanResprayVehicle',
    getModColor1TextLabel: 'getVehicleModColor1Name', getModColor2TextLabel: 'getVehicleModColor2Name',
    getModKit: 'getVehicleModKit', getModKitType: 'getVehicleModKitType', getNumModKits: 'getNumModKits',
    getModModifierValue: 'getVehicleModModifierValue', getModSlotName: 'getModSlotName',
    doesExtraExist: 'doesExtraExist', isToggleModOn: 'isToggleModOn',
    removeMod: 'removeVehicleMod', releasePreloadMods: 'releasePreloadMods',
    getLivery: 'getVehicleLivery', getLiveryCount: 'getVehicleLiveryCount',
    getLiveryName: 'getLiveryName', setLivery: 'setVehicleLivery',
    isHighDetail: 'isVehicleHighDetail', setLodMultiplier: 'setVehicleLodMultiplier',
    requestHighDetailModel: 'requestVehicleHighDetailModel', removeHighDetailModel: 'removeVehicleHighDetailModel',
    trackVisibility: 'trackVehicleVisibility', isVisible: 'isVehicleVisible',
    getAttachedToTowTruck: 'getEntityAttachedToTowTruck', detachFromAnyTowTruck: 'detachVehicleFromAnyTowTruck',
    setTowTruckCraneHeight: 'setVehicleTowTruckArmPosition', isAttachedToTrailer: 'isVehicleAttachedToTrailer',
    detachFromTrailer: 'detachVehicleFromTrailer', detachFromAnyCargobob: 'detachVehicleFromAnyCargobob',
    getAttachedToCargobob: 'getVehicleAttachedToCargobob', retractCargobobHook: 'removePickUpRopeForCargobob',
    isCargobobHookActive: 'doesCargobobHavePickUpRope', isCargobobMagnetActive: 'doesCargobobHavePickupMagnet',
    cargobobMagnetGrab: 'setCargobobPickupMagnetActive', doesHaveWeapon: 'doesVehicleHaveWeapons',
    isHeliPartBroken: 'isHeliPartBroken', setHeliBladesFullSpeed: 'setHeliBladesFullSpeed',
    setHeliBladeSpeed: 'setHeliBladesSpeed', getHeliMainRotorHealth: 'getHeliMainRotorHealth',
    getHeliTailRotorHealth: 'getHeliTailRotorHealth', setCeilingHeight: 'setVehicleCeilingHeight',
    getLandingGearState: 'getLandingGearState', setLandingGear: 'controlLandingGear',
    disablePlaneAileron: 'disablePlaneAileron', openBombBayDoors: 'openBombBayDoors', closeBombBayDoors: 'closeBombBayDoors',
    setBoatAnchor: 'setBoatAnchor', setRudderBroken: 'setVehicleRudderBroken',
    getTrainCarriage: 'getTrainCarriage', setTrainCruiseSpeed: 'setTrainCruiseSpeed', setTrainSpeed: 'setTrainSpeed',
    setMissionTrainCoords: 'setMissionTrainCoords', setRenderTrainAsDerailed: 'setRenderTrainAsDerailed',
    setPlaybackToUseAi: 'setPlaybackToUseAi', setPlayersLast: 'setPlayersLastVehicle',
    ejectJb700Roof: 'popOffVehicleRoofWithImpulse',
});

export function createEntities(mint, side, hooks = {}) {
    if (side !== 'server' && side !== 'client') throw new TypeError('Entity side must be server or client');
    const server = side === 'server';
    const playerVoice = server ? null : createPlayerVoice(mint);
    const warn = hooks.warn ?? createMigrationWarnings(mint, side);
    const globalDimension = mint.globalDimension ?? -2147483648;
    const toDimension = value => {
        if (value === -1 || value === 0xffffffff) return globalDimension;
        if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) {
            throw new RangeError('MiNT supports RAGE dimensions 0..2147483647 and global -1 or 4294967295');
        }
        return value;
    };
    const fromDimension = value => {
        if (value === globalDimension) return 0xffffffff;
        if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) {
            return unsupported('MiNT public negative dimension in the RAGE API');
        }
        return value;
    };
    const labelFont = value => {
        if (value === undefined) return 'Inter';
        if (typeof value === 'number') {
            integer(value, 0, 0xffffffff, 'RAGE label font');
            // MiNT embeds Inter; RAGE font IDs have no corresponding MiNT font family.
            return 'Inter';
        }
        if (typeof value !== 'string' || !value.length) {
            return unsupported('label font requires a MiNT font family string or a RAGE font ID');
        }
        return value;
    };
    let wrappers = new WeakMap();
    let hosts = new WeakMap();
    let kinds = new WeakMap();
    let playerNames = new WeakMap();
    let spawnVitals = new WeakMap();
    let playerMethods = new WeakMap();
    let disposed = false;
    const registeredPlayerMethods = new Set();
    class Player {
        constructor() { throw new TypeError('Players are created by MiNT, not with new mp.Player()'); }
    }
    const clientPrototypes = server ? null : {
        peds: { ...clientEntity.methods, ...clientPed.methods },
        vehicles: { ...clientEntity.methods, ...clientVehicle.methods },
        objects: { ...clientEntity.methods, ...clientObject.methods },
    };
    if (!server) Object.assign(Player.prototype, clientPrototypes.peds, clientPlayer.methods);
    const owned = new Set();
    const playerBlips = new Map();
    const pendingVehicleVisuals = new Map();
    const pendingPedSetup = new Map();
    const blipRanges = new Map();
    let blipRangeTick;
    // Only player movement requires a sweep. Setters refresh their own blip immediately.
    const BLIP_RANGE_SWEEP = 150;
    let blipRangeSweep = 0;
    function tickBlipRanges() {
        const now = Date.now();
        if (now - blipRangeSweep < BLIP_RANGE_SWEEP) return;
        blipRangeSweep = now;
        const origin = blipOrigin();
        for (const [host, state] of blipRanges) updateBlipRange(host, state, origin);
    }
    function forgetBlipRange(host) {
        blipRanges.delete(host);
        if (!blipRanges.size && blipRangeTick !== undefined) {
            mint.clearEveryTick(blipRangeTick);
            blipRangeTick = undefined;
        }
    }
    function blipOrigin() {
        const player = mint.Player?.local;
        return player?.valid ? player.pos : null;
    }
    function updateBlipRange(host, state, origin = blipOrigin()) {
        if (!host.valid) { forgetBlipRange(host); return; }
        const pos = host.pos;
        const nearby = origin !== null
            && (origin.x - pos.x) ** 2 + (origin.y - pos.y) ** 2 + (origin.z - pos.z) ** 2 <= state.distance ** 2;
        // A distant global area still belongs on the pause map. GTA display 3
        // removes it from the minimap without disabling the map overlay.
        const mapOnly = !nearby && host.shortRange === false && isA(host, 'RadiusBlip')
            && (state.display === 2 || state.display === 3 || state.display === 4);
        const display = mapOnly ? 3 : state.display;
        if (display !== undefined && host.display !== display) host.display = display;
        const visible = state.visible && (nearby || mapOnly);
        if (host.visible !== visible) host.visible = visible;
    }
    const pools = {};
    const isA = (value, name) => typeof mint[name] === 'function' && value instanceof mint[name];
    // RAGE stores a tube's center and half-height. MiNT uses its base and full height.
    function tubeCenter(host, base) {
        return new Vector3(base.x, base.y, base.z + host.height / 2);
    }
    function kindOf(value) {
        const known = kinds.get(value);
        if (known) return known;
        for (const [pool, names] of Object.entries(classes)) {
            if (names.some(name => isA(value, name))) {
                kinds.set(value, pool);
                return pool;
            }
        }
        return null;
    }
    const isHost = value => isA(value, 'BaseObject') || kindOf(value) !== null;
    const unwrap = value => hosts.get(value) ?? value;

    // A game-owned prop has no MiNT identity or lifetime callbacks. Borrow it
    // only for this frame and never insert it in the pool of owned objects.
    class BorrowedObject {
        #handle;
        #frame;
        #model;
        constructor(handle) {
            this.#handle = handle;
            this.#frame = hooks.native('getFrameCount');
            this.#model = hooks.native('getEntityModel', handle);
        }
        get type() { return 'object'; }
        get isWeak() { return true; }
        get valid() {
            if (!disposed && this.#handle && this.#frame === hooks.native('getFrameCount')
                && isGameObject(this.#handle) && this.#model === hooks.native('getEntityModel', this.#handle)) return true;
            this.#handle = 0;
            return false;
        }
        get handle() { return this.valid ? this.#handle : 0; }
        #requireHandle() {
            if (!this.valid) throw new Error('Borrowed GTA object has expired');
            return this.#handle;
        }
        get model() { this.#requireHandle(); return this.#model; }
        get position() { return this.getCoords(); }
        get rotation() { return this.getRotation(); }
        getModel() { return this.model; }
        getCoords(alive = true) { return new Vector3(hooks.native('getEntityCoords', this.#requireHandle(), alive)); }
        getRotation(order = 2) { return new Vector3(hooks.native('getEntityRotation', this.#requireHandle(), order)); }
        doesExist() { return this.valid; }
        destroy() { this.#handle = 0; }
    }
    function isGameObject(handle) {
        return hooks.native('doesEntityExist', handle) && hooks.native('getEntityType', handle) === 3;
    }

    function viewPlayer(player) {
        const observer = hosts.get(player);
        if (disposed || !observer?.valid || kindOf(observer) !== 'players') {
            throw new TypeError('Expected a valid player from this bridge');
        }
        return observer;
    }

    function convert(value, incoming) {
        let nodes = 0;
        const active = new Set();
        function visit(item, depth) {
            if (++nodes > 4096 || depth > 16) throw new RangeError('Bridge value exceeds MiNT nesting/node limits');
            if (typeof item === 'bigint') {
                // CLR sends integers as Int64. JS resources can also send explicit bigints.
                return incoming && hooks.coerceSafeIntegers && item >= -9007199254740991n && item <= 9007199254740991n
                    ? Number(item) : item;
            }
            if (item === null || ['boolean', 'string'].includes(typeof item)) return item;
            if (typeof item === 'number' && Number.isFinite(item)) return item;
            if (item === undefined && depth === 0) return item;
            if (typeof item !== 'object') throw new TypeError('Unsupported bridge value');
            const special = hooks.convert?.(item, incoming);
            if (special !== undefined) return special;
            if (hosts.has(item)) return incoming ? item : hosts.get(item);
            if (isHost(item)) return incoming ? (wrap(item) ?? item) : item;
            if (item instanceof Vector3 || isA(item, 'Vector3')) return incoming ? new Vector3(item) : xyz(item);
            if (item instanceof Uint8Array) return item;
            if (active.has(item)) throw new TypeError('Cyclic bridge value');
            const array = Array.isArray(item);
            if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
                let toJSON;
                if (server && !incoming) {
                    // Read data methods only; accessors must not execute during conversion.
                    for (let owner = item, hops = 0; owner && hops <= 16; owner = Object.getPrototypeOf(owner), hops++) {
                        const descriptor = Object.getOwnPropertyDescriptor(owner, 'toJSON');
                        if (descriptor) { toJSON = descriptor.value; break; }
                    }
                }
                if (typeof toJSON !== 'function') {
                    throw new TypeError('Bridge values must be plain objects, arrays, vectors, or entities');
                }
                active.add(item);
                try { return visit(toJSON.call(item), depth + 1); }
                finally { active.delete(item); }
            }
            active.add(item);
            const result = array ? [] : Object.create(null);
            const keys = Reflect.ownKeys(item);
            if (array && (keys.length !== item.length + 1 || keys.some(key => key !== 'length' && !/^(0|[1-9]\d*)$/.test(String(key))))) {
                throw new TypeError('Sparse or decorated arrays are not supported');
            }
            for (const key of keys) {
                if (array && key === 'length') continue;
                const descriptor = Object.getOwnPropertyDescriptor(item, key);
                if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)) {
                    throw new TypeError('Accessors, symbols and hidden properties are not supported');
                }
                Object.defineProperty(result, key, { value: visit(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
            }
            active.delete(item);
            return result;
        }
        return visit(value, 0);
    }
    const toHost = value => convert(value, false);
    const fromHost = value => convert(value, true);
    const checkCall = (event, args) => {
        if (typeof event !== 'string' || !event) throw new TypeError('Event name must be a nonempty string');
        if (!Array.isArray(args)) throw new TypeError('Event arguments must be an array');
        hooks.checkCall?.(event, args);
    };

    // MiNT accepts current vitals only after the client confirms a spawn.
    // Retain writes for that spawn only, never for an ordinary dead player.
    function finishSpawn(host, confirmed) {
        const pending = spawnVitals.get(host);
        if (!pending) return;
        spawnVitals.delete(host);
        if (!confirmed || !host.valid) return;
        for (const key of ['maxHealth', 'armour', 'health']) {
            if (Object.hasOwn(pending, key)) host[key] = pending[key];
        }
    }

    function wrap(host) {
        if (host == null) return null;
        if (hosts.has(host)) return host;
        if (wrappers.has(host)) return wrappers.get(host);
        const kind = kindOf(host);
        if (!kind) return null;
        const target = clientPrototypes?.[kind] ? Object.create(clientPrototypes[kind]) : {};
        wrappers.set(host, target);
        hosts.set(target, host);
        const snapshot = () => kind === 'players' && !host.valid ? hooks.getSnapshot?.(host) : undefined;
        const snapshotNames = { pos: 'position', rot: 'rotation', currentInterior: 'interior' };
        const read = key => {
            const saved = snapshot();
            const snapshotKey = snapshotNames[key] ?? key;
            return saved && Object.hasOwn(saved, snapshotKey) ? saved[snapshotKey] : host[key];
        };
        const writable = () => server || owned.has(host) || host === mint.Player?.local;
        function property(name, key = name, get = value => value, set = value => value, canWrite = writable) {
            Object.defineProperty(target, name, {
                enumerable: true,
                get: () => get(read(key)),
                set: value => {
                    if (!canWrite()) return unsupported(`${types[kind]}.${name} setter on this host`);
                    host[key] = set(value);
                },
            });
        }
        function method(name, hostName = name) {
            target[name] = (...args) => {
                if (typeof host[hostName] !== 'function') return unsupported(`${types[kind]}.${name}`);
                const result = host[hostName](...toHost(args));
                return result instanceof Promise ? result.then(fromHost) : fromHost(result);
            };
        }
        function nativeHandle(name, args) {
            if (!hooks.native) return unsupported(`${types[kind]}.${name}: native bridge`);
            const handle = !disposed && host.valid ? host.scriptID : 0;
            if (kind === 'peds' && !disposed && host.valid && owned.has(host)) {
                if (handle === 0 && args && deferPedSetup(host, name, args)) return;
                // A mod's stream-in handler can run before our gameEntityCreate listener.
                if (handle > 0 && pendingPedSetup.has(host)) applyPedSetup(host);
            }
            if (disposed || !host.valid || !Number.isInteger(handle) || handle <= 0) {
                if (name === 'doesEntityExist') return 0;
                throw new Error('Entity must be valid and streamed in before calling a native');
            }
            return handle;
        }
        const dispatchNative = (name, args) => {
            const handle = nativeHandle(name, args);
            if (handle === undefined) return;
            return handle ? hooks.native(name, handle, ...args.map(unwrap)) : false;
        };
        const native = (name, ...args) => dispatchNative(name, args);
        function attachmentTarget(value, vehicleOnly = false) {
            const other = unwrap(value);
            if (isHost(other)) {
                const allowed = vehicleOnly ? ['vehicles'] : ['players', 'vehicles', 'peds', 'objects'];
                if (!allowed.includes(kindOf(other))) {
                    throw new TypeError('Unexpected attachment target type');
                }
                if (!other.valid || !Number.isInteger(other.scriptID) || other.scriptID <= 0) {
                    throw new Error('Attachment target must be streamed in');
                }
            } else if (!Number.isInteger(other) || other <= 0 || other > 0x7fffffff) {
                throw new TypeError('Attachment target must be an entity or handle');
            }
            if (other === host || (other.scriptID ?? other) === host.scriptID) {
                throw new Error('Cannot attach an entity to itself');
            }
            return other;
        }
        function nativeMethod(name, hostName) { target[name] = (...args) => native(hostName, ...args); }
        Object.defineProperties(target, {
            id: { enumerable: true, get: () => host.id },
            type: { enumerable: true, value: types[kind] },
            valid: { enumerable: true, get: () => host.valid },
            remoteId: { enumerable: true, get: () => server ? host.id : host.remoteID },
            handle: { enumerable: true, get: () => server ? unsupported(`${types[kind]}.handle on server`) : host.scriptID },
        });
        if (kind === 'colshapes' && isA(host, 'ColshapeCylinder')) {
            property('position', 'pos', value => tubeCenter(host, value), value => {
                const base = xyz(value);
                base.z -= host.height / 2;
                return base;
            });
        } else property('position', 'pos', value => new Vector3(value), xyz);
        property('dimension', 'dimension', fromDimension, toDimension, () => server || owned.has(host));
        if ('rot' in host && kind !== 'blips') {
            const rawDegrees = kind === 'markers' || kind === 'pickups';
            property('rotation', 'rot', value => new Vector3(rawDegrees ? value : rotation(value, degrees)),
                value => rawDegrees ? xyz(value) : rotation(value, radians));
        }
        if ('model' in host) property('model', 'model', undefined, modelHash,
            () => kind === 'vehicles' ? !server && owned.has(host) : writable() && (kind !== 'players' || server));
        const localBlip = !server && kind === 'blips' && (owned.has(host) || host.isRemote === false);
        for (const name of ['alpha', 'visible', 'streamingDistance']) {
            if (name === 'visible' && localBlip) continue;
            const validate = name === 'alpha' && kind === 'pickups' ? value => integer(value, 0, 255, 'Pickup alpha') : undefined;
            if (name in host) property(name, name, undefined, validate, name === 'streamingDistance' ? () => false : writable);
        }
        // LocalPed emits baseObjectCreate inside its constructor. The wrapper can
        // already be cached when create() records ownership. Check it on write.
        if (!server && kind === 'peds' && typeof mint.LocalPed === 'function'
            && host instanceof mint.LocalPed && 'frozen' in host) {
            property('frozen', 'frozen', undefined, boolean);
        }
        if (server && !('alpha' in host) && ['players', 'vehicles', 'peds'].includes(kind)) {
            // Only observers and the local player need this visual override. Objects already replicate alpha.
            Object.defineProperty(target, 'alpha', {
                enumerable: true,
                get: () => host.getStreamSyncedMeta(entityAlphaKey) ?? 255,
                set(value) {
                    integer(value, 0, 255, 'Entity alpha');
                    if (disposed || !host.valid) throw new Error('Cannot change alpha on a removed entity');
                    if (value === 255) host.deleteStreamSyncedMeta(entityAlphaKey);
                    else host.setStreamSyncedMeta(entityAlphaKey, value);
                },
            });
        }
        if (['players', 'vehicles', 'objects', 'peds'].includes(kind)) {
            if (server) {
                target.isStreamedFor = player => {
                    const observer = hosts.get(player);
                    if (!host.valid || !observer?.valid || kindOf(observer) !== 'players') {
                        throw new TypeError('isStreamedFor requires a valid entity and a player from this bridge');
                    }
                    return observer.isEntityInStreamRange(host);
                };
                if (kind === 'players' || kind === 'vehicles') target.isStreamed = target.isStreamedFor;
                Object.defineProperty(target, 'streamedPlayers', { enumerable: true, get: () => {
                    if (!host.valid) throw new Error('Cannot query streaming for a destroyed entity');
                    // Players list what they see; other entities list the players that see them.
                    return mint.Player.all.filter(player => player.valid && player !== host
                        && (kind === 'players' ? host.isEntityInStreamRange(player) : player.isEntityInStreamRange(host))).map(wrap);
                } });
                for (const name of ['frozen', 'collision']) if (name in host) property(name);
                // Server extension mirrors mint-server Entity.attachTo, including radians and named bones.
                target.attachTo = (...args) => {
                    if (args.length !== 7 && args.length !== 8) {
                        return unsupported('server entity.attachTo: RAGE attachTo is a client native; use the mint-server Entity.attachTo signature (target, entityBone, ownBone, pos, rotRadians, enableCollisions, noFixedRotation[, attachment])');
                    }
                    const [other, entityBone, ownBone, pos, rot, collision, noFixedRotation, attachment] = args;
                    const parent = hosts.get(other);
                    if (disposed || !host.valid || !parent?.valid || parent === host
                        || !['players', 'vehicles', 'peds', 'objects'].includes(kindOf(parent))) {
                        throw new TypeError('Attachment requires two distinct live entities from this bridge');
                    }
                    host.attachTo(parent, entityBone, ownBone, xyz(pos), xyz(rot), boolean(collision),
                        boolean(noFixedRotation), attachment);
                };
                method('detach');
            } else {
                clientEntity.calls.set(target, dispatchNative);
                for (const [name, key] of Object.entries({
                    getAlpha: 'getEntityAlpha', resetAlpha: 'resetEntityAlpha', getModel: 'getEntityModel',
                    setDynamic: 'setEntityDynamic', setCanBeDamaged: 'setEntityCanBeDamaged',
                    getHeading: 'getEntityHeading', setHeading: 'setEntityHeading', getHealth: 'getEntityHealth',
                    getSpeed: 'getEntitySpeed', getSpeedVector: 'getEntitySpeedVector',
                    getPitch: 'getEntityPitch', getRoll: 'getEntityRoll', isInWater: 'isEntityInWater',
                    getLodDist: 'getEntityLodDist', setLodDist: 'setEntityLodDist',
                    isPlayingAnim: 'isEntityPlayingAnim', playAnim: 'playEntityAnim', setVelocity: 'setEntityVelocity',
                    playSynchronizedAnim: 'playSynchronizedEntityAnim', setAnimSpeed: 'setEntityAnimSpeed',
                    setAnimCurrentTime: 'setEntityAnimCurrentTime',
                    getAnimCurrentTime: 'getEntityAnimCurrentTime', isInAir: 'isEntityInAir',
                    setMaxSpeed: 'setEntityMaxSpeed', stopAnim: 'stopEntityAnim',
                    setProofs: 'setEntityProofs', setNoCollision: 'setEntityNoCollisionEntity',
                    doesExist: 'doesEntityExist',
                })) nativeMethod(name, key);
                for (const [name, key] of Object.entries({
                    getCollisionNormalOfLastHitFor: 'getCollisionNormalOfLastHitForEntity',
                    getForwardVector: 'getEntityForwardVector', getRotationVelocity: 'getEntityRotationVelocity',
                    getOffsetFromGivenWorldCoords: 'getOffsetFromEntityGivenWorldCoords',
                    getOffsetFromInWorldCoords: 'getOffsetFromEntityInWorldCoords', getVelocity: 'getEntityVelocity',
                    getWorldPositionOfBone: 'getWorldPositionOfEntityBone',
                })) target[name] = (...args) => new Vector3(native(key, ...args));
                target.getMatrix = () => {
                    // GTA writes the forward vector before the right vector.
                    const [, forward, right, up, position] = native('getEntityMatrix');
                    return { rightVector: new Vector3(right), forwardVector: new Vector3(forward),
                        upVector: new Vector3(up), position: new Vector3(position) };
                };
                target.getQuaternion = () => {
                    const [, x, y, z, w] = native('getEntityQuaternion');
                    return { x, y, z, w };
                };
                target.getCoords = (alive = true) => new Vector3(native('getEntityCoords', alive));
                target.isDead = () => native('isEntityDead', false);
                target.getRotation = (order = 2) => new Vector3(native('getEntityRotation', order));
                target.setRotation = (x, y, z, order = 2, physics = true) => native('setEntityRotation', x, y, z, order, physics);
                target.setCoordsNoOffset = (x, y, z, keepTasks = true, keepIK = true, doWarp = true) =>
                    native('setEntityCoordsNoOffset', x, y, z, keepTasks, keepIK, doWarp);
                target.setCoords = (x, y, z, xAxis = false, yAxis = false, zAxis = false, clearArea = false) =>
                    native('setEntityCoords', x, y, z, xAxis, yAxis, zAxis, clearArea);
                target.setVisible = (visible, unknown = false) => native('setEntityVisible', visible, unknown);
                // RAGE predates the additional damage-source and cleanup flags in the current GTA ABI.
                target.setHealth = value => native('setEntityHealth', value, 0, 0);
                target.setInvincible = value => native('setEntityInvincible', value, false);
                target.setAlpha = (alpha, skin = false) => native('setEntityAlpha', alpha, skin);
                target.attachTo = (other, bone, x, y, z, rx, ry, rz, p9, softPinning, collision, isPed, vertexIndex, fixedRot) => {
                    // GTA's added p15 releases ownership on detach. RAGE has no such argument; retain ownership.
                    return native('attachEntityToEntity', attachmentTarget(other), bone, x, y, z, rx, ry, rz,
                        p9, softPinning, collision, isPed, vertexIndex, fixedRot, false);
                };
                target.attachToPhysically = (other, bone, otherBone, x1, y1, z1, x2, y2, z2, rx, ry, rz, strength,
                    fixedRot, initialWarp = true, collision = false, separate = true, rotationOrder = 2) =>
                    native('attachEntityToEntityPhysically', attachmentTarget(other), bone, otherBone,
                        x1, y1, z1, x2, y2, z2, rx, ry, rz, strength, fixedRot, initialWarp, collision, separate,
                        integer(rotationOrder, 0, 5, 'Attachment rotation order'));
                nativeMethod('processAttachments', 'processEntityAttachments');
                target.detach = (dynamic = true, collision = true) => native('detachEntity', dynamic, collision);
                for (const name of ['isAttached', 'isAttachedToAnyObject', 'isAttachedToAnyPed', 'isAttachedToAnyVehicle']) {
                    nativeMethod(name, `isEntity${name.slice(2)}`);
                }
                nativeMethod('isAttachedTo', 'isEntityAttachedToEntity');
                nativeMethod('getAttachedTo', 'getEntityAttachedTo');
                nativeMethod('getBoneIndexByName', 'getEntityBoneIndexByName');
                nativeMethod('freezePosition', 'freezeEntityPosition');
                nativeMethod('setCollision', 'setEntityCollision');
                target.setLoadCollisionFlag = (toggle, p2 = false) => native('setEntityLoadCollisionFlag', toggle, p2);
                if (kind === 'objects') {
                    clientObject.calls.set(target, dispatchNative);
                    target.hasBeenBroken = () => native('hasObjectBeenBroken', false);
                    target.setTrafficlightOverride = state =>
                        native('setEntityTrafficlightOverride', integer(state, 0, 3, 'Traffic light override'));
                    let notifyStreaming = true;
                    Object.defineProperties(target, {
                        isWeak: { enumerable: true, value: false },
                        notifyStreaming: {
                            enumerable: true,
                            get: () => notifyStreaming,
                            set(value) { notifyStreaming = boolean(value); },
                        },
                    });
                    nativeMethod('placeOnGroundProperly', 'placeObjectOnGroundProperly');
                    nativeMethod('setActivatePhysicsAsSoonAsItIsUnfrozen', 'setActivateObjectPhysicsAsSoonAsItIsUnfrozen');
                }
            }
        }
        target.destroy = () => {
            if (kind === 'players' || (!server && !owned.has(host))) return unsupported(`${types[kind]}.destroy on this host`);
            host.destroy();
            owned.delete(host);
            forgetVehicleVisuals(host);
            forgetPedSetup(host);
            forgetBlipRange(host);
        };
        target.dist = pos => target.position.distance(new Vector3(pos));
        target.distSquared = pos => target.position.distanceSqr(new Vector3(pos));
        const localMetadata = () => !server && owned.has(host);
        const ownMetadata = key => !server && kind === 'players' && host === mint.Player.local
            && mint.hasLocalMeta?.(key);
        target.getVariable = key => fromHost(ownMetadata(key) ? mint.getLocalMeta(key) : localMetadata() ? host.getMeta(key)
            : host.hasSyncedMeta(key) ? host.getSyncedMeta(key) : host.getStreamSyncedMeta?.(key));
        target.hasVariable = key => ownMetadata(key) || (localMetadata() ? host.hasMeta(key)
            : host.hasSyncedMeta(key) || (host.hasStreamSyncedMeta?.(key) ?? false));
        target.setVariable = (key, value) => {
            if (server) host.setSyncedMeta(key, toHost(value));
            else if (localMetadata()) host.setMeta(key, toHost(value));
            else unsupported(`${types[kind]}.setVariable on a server entity`);
        };
        target.setVariables = values => { for (const [key, value] of Object.entries(values)) target.setVariable(key, value); };
        target.deleteVariable = key => {
            if (server) host.deleteSyncedMeta(key);
            else if (localMetadata()) host.deleteMeta(key);
            else unsupported(`${types[kind]}.deleteVariable on a server entity`);
        };
        if (typeof host.getStreamSyncedMeta === 'function') {
            target.getStreamVariable = key => fromHost(host.getStreamSyncedMeta(key));
            target.hasStreamVariable = key => host.hasStreamSyncedMeta(key);
            if (server) {
                target.setStreamVariable = (key, value) => host.setStreamSyncedMeta(key, toHost(value));
                target.setStreamVariables = values => {
                    for (const [key, value] of Object.entries(values)) target.setStreamVariable(key, value);
                };
            }
        }
        Object.defineProperty(target, 'data', { enumerable: true, value: new Proxy(Object.create(null), {
            get: (_, key) => typeof key === 'string' ? target.getVariable(key) : undefined,
            set: (_, key, value) => { target.setVariable(key, value); return true; },
            deleteProperty: (_, key) => { target.deleteVariable(key); return true; },
            has: (_, key) => target.hasVariable(key),
            ownKeys: () => localMetadata() ? host.getMetaDataKeys() : [...new Set([
                ...host.getSyncedMetaKeys(), ...(host.getStreamSyncedMetaKeys?.() ?? []),
            ])],
            getOwnPropertyDescriptor: (_, key) => target.hasVariable(key)
                ? { configurable: true, enumerable: true, writable: true, value: target.getVariable(key) } : undefined,
        }) });
        if (kind === 'players' || kind === 'peds') {
            // MiNT already accounts for GTA's 100-point ped health offset.
            // This also applies to playerQuit snapshots and custom maxima.
            const healthToHost = value => {
                if (!Number.isFinite(value) || value < 0) throw new TypeError('Health must be a finite nonnegative number');
                return Math.round(value);
            };
            for (const key of ['health', 'maxHealth', 'armour']) {
                const convertVital = key === 'armour' ? value => value : healthToHost;
                if (!server || kind !== 'players') {
                    property(key, key, undefined, convertVital, () => server);
                    continue;
                }
                Object.defineProperty(target, key, {
                    enumerable: true,
                    get: () => spawnVitals.get(host)?.[key] ?? read(key),
                    set(value) {
                        const converted = convertVital(value);
                        const pending = spawnVitals.get(host);
                        if (!pending) host[key] = converted;
                        else pending[key] = integer(converted, 0, 1000, key);
                    },
                });
            }
            if (!server && kind === 'players' && host === mint.Player.local) {
                let waitingForPed = false;
                Object.defineProperty(target, 'weapon', {
                    enumerable: true,
                    get() {
                        // The live query already checks the ped. Reading isDead
                        // on every access would build a second player snapshot.
                        if (!host.scriptID || (waitingForPed && host.isDead)) return 0;
                        try {
                            const weapon = host.currentWeapon;
                            waitingForPed = false;
                            return weapon;
                        } catch (error) {
                            if (error?.message !== 'LocalPlayer.currentWeapon is unavailable') throw error;
                            waitingForPed = true;
                            return 0;
                        }
                    },
                    set() { return unsupported('player.weapon setter on this host'); },
                });
            } else property('weapon', 'currentWeapon', undefined, undefined, () => server);
            property('heading', 'rot', value => degrees(value.z), value => ({ ...xyz(read('rot')), z: radians(value) }));
        }
        if (kind === 'peds') Object.defineProperty(target, 'controller', { enumerable: true,
            get: () => wrap(host.netOwner), set: value => {
                if (!server) return unsupported('ped.controller setter on client');
                if (value == null) host.resetNetOwner(true);
                else host.setNetOwner(unwrap(value), true);
            } });
        if (kind === 'peds' && server) {
            Object.defineProperty(target, 'invincible', {
                enumerable: true,
                get: () => host.isStaticEntity || host.invincible,
                set(value) {
                    if (!boolean(value) && host.isStaticEntity) return unsupported('ped.invincible: false requires dynamic: true in MiNT');
                    if (!('invincible' in host)) return unsupported('ped.invincible requires an updated MiNT server');
                    host.invincible = value;
                },
            });
        }
        if (kind === 'players') {
            const cacheName = () => {
                const alias = host.getSyncedMeta?.(playerNameKey);
                if (typeof alias === 'string') playerNames.set(host, alias);
                else playerNames.delete(host);
            };
            if (host.valid) cacheName();
            Object.defineProperty(target, 'name', { enumerable: true,
                get: () => {
                    if (host.valid) cacheName();
                    // The client quit snapshot may contain a newer alias than its last metadata update.
                    if (!server && snapshot()?.name !== undefined) return snapshot().name;
                    return playerNames.get(host) ?? read('name');
                },
                set: value => {
                    if (!server) return unsupported('player.name setter on client');
                    if (!host.valid) throw new Error('Cannot rename a disconnected player');
                    const alias = playerName(value);
                    host.setSyncedMeta(playerNameKey, alias);
                    playerNames.set(host, alias);
                },
            });
            // The native quit snapshot omits IP; retain it only in the private server wrapper.
            const ip = server && host.valid ? host.ip : undefined;
            Object.defineProperty(target, 'ip', { enumerable: true,
                get: () => server ? ip ?? snapshot()?.ip : read('ip'),
                set: () => unsupported('player.ip setter on this host'),
            });
            property('ping', 'ping', undefined, undefined, () => false);
            // These are actual Rockstar hints; never substitute unrelated hardware/platform identifiers.
            if (server) {
                property('socialClub', 'socialClubName', undefined, undefined, () => false);
                property('rgscId', 'socialID', undefined, undefined, () => false);
                // MiNT's persisted install identifier; independent of a RAGE hardware serial.
                property('serial', 'hwidHash', undefined, undefined, () => false);
                for (const name of ['isAiming', 'isReloading', 'isEnteringVehicle', 'isLeavingVehicle', 'isInMelee', 'isOnLadder', 'isInCover']) {
                    property(name, name, undefined, undefined, () => false);
                }
                property('aimTarget', 'entityAimingAt', wrap, undefined, () => false);
                Object.defineProperty(target, 'weaponAmmo', { enumerable: true,
                    get: () => {
                        const saved = snapshot();
                        return saved ? saved.currentAmmo : host.getWeaponAmmo(host.currentWeapon);
                    },
                    set: value => host.setWeaponAmmo(host.currentWeapon, value) });
                Object.defineProperty(target, 'allWeapons', { enumerable: true,
                    get: () => Object.fromEntries(host.weapons.map(({ hash }) => [hash, host.getWeaponAmmo(hash)])) });
            }
            Object.defineProperty(target, 'vehicle', { enumerable: true, get: () => {
                const saved = snapshot();
                if (!saved) return wrap(host.vehicle);
                return server ? pools.vehicles.at(saved.vehicleId) : pools.vehicles.atRemoteId(saved.vehicleId);
            } });
            property('seat', 'seat', value => value == null || value < 1 ? -1 : value - 1, undefined, () => false);
            target.isDead = () => read('isDead');
            if (!server) {
                for (const name of ['isAiming', 'isEnteringVehicle', 'isLeavingVehicle', 'isInCover']) {
                    property(name, name, undefined, undefined, () => false);
                }
                target.getName = () => target.name;
                Object.defineProperty(target, 'isTypingInTextChat', { enumerable: true,
                    get: () => !disposed && host.valid && hooks.isTypingInTextChat?.(host) === true });
                target.setPosition = (x, y, z) => {
                    if (!host.valid) throw new Error('Cannot move a removed player');
                    if (x !== null && typeof x === 'object' && y === undefined && z === undefined) {
                        target.position = x;
                    } else {
                        if (![x, y, z].every(Number.isFinite)) throw new TypeError('Expected a position or three finite coordinates');
                        target.position = { x, y, z };
                    }
                };
                target.getMaxArmour = () => read('maxArmour');
                target.getPed = target.getPedScriptIndex = () => nativeHandle('getPed');
                nativeMethod('hasUseScenarioTask', 'pedHasUseScenarioTask');
                // PLAYER commands take the GTA player index. Neither a MiNT
                // remote ID nor a character's script handle is that index.
                const localPlayerCall = (name, args, method) => {
                    if (host !== mint.Player.local) {
                        warn('player.' + method, 'Requires the local GTA player. Use mp.players.local on the owning client.');
                        return;
                    }
                    nativeHandle(name);
                    const index = integer(hooks.native('playerId'), 0, 255, 'GTA player index');
                    return hooks.native(name, index, ...args.map(unwrap));
                };
                clientPlayer.calls.set(target, localPlayerCall);
                target.getWantedCentrePosition = () => {
                    const value = localPlayerCall('getPlayerWantedCentrePosition', [], 'getWantedCentrePosition');
                    return value === undefined ? undefined : new Vector3(value);
                };
                target.getParachutePackTintIndex = () =>
                    localPlayerCall('getPlayerParachutePackTintIndex', [], 'getParachutePackTintIndex')?.[1];
                target.getReserveParachuteTintIndex = () =>
                    localPlayerCall('getPlayerReserveParachuteTintIndex', [], 'getReserveParachuteTintIndex')?.[1];
                target.getParachuteSmokeTrailColor = () => {
                    const values = localPlayerCall('getPlayerParachuteSmokeTrailColor', [], 'getParachuteSmokeTrailColor');
                    if (values) return { r: values[1], g: values[2], b: values[3] };
                };
                property('isVoiceActive', 'isTalking', undefined, undefined, () => false);
                Object.defineProperty(target, 'voiceVolume', {
                    enumerable: true,
                    get: () => read('spatialVolume'),
                    set: value => {
                        if (!Number.isFinite(value) || value < 0) throw new RangeError('Expected a nonnegative voice volume');
                        if (!host.valid) throw new Error('Cannot change voice volume for a disconnected player');
                        if (!('spatialVolume' in host) || !('nonSpatialVolume' in host)) return unsupported('player.voiceVolume');
                        // RAGE resources sometimes request gain above unity. Both MiNT mixers cap it at 1.
                        const gain = Math.min(value, 1);
                        const previous = host.spatialVolume;
                        host.spatialVolume = gain;
                        try { host.nonSpatialVolume = gain; }
                        catch (error) { host.spatialVolume = previous; throw error; }
                    },
                });
                playerVoice.install(target, host);
                Object.defineProperty(target, 'blip', { enumerable: true, get: () => playerBlips.get(host) ?? 0 });
                target.destroyBlip = () => removePlayerBlip(host);
                target.createBlip = sprite => {
                    integer(sprite, 0, 0x7fffffff, 'Player blip sprite');
                    target.destroyBlip();
                    const handle = native('addBlipForEntity');
                    if (!Number.isInteger(handle) || handle <= 0) throw new Error('Failed to create player blip');
                    if (!playerBlips.size) {
                        mint.on('gameEntityDestroy', removePlayerBlip);
                        mint.on('baseObjectRemove', removePlayerBlip);
                    }
                    playerBlips.set(host, handle);
                    try { hooks.native('setBlipSprite', handle, sprite); }
                    catch (error) { target.destroyBlip(); throw error; }
                };
            }
            if (server) {
                target.setOwnVariable = (key, value) => host.setLocalMeta(key, toHost(value));
                target.setOwnVariables = values => {
                    for (const [key, value] of Object.entries(values)) target.setOwnVariable(key, value);
                };
                target.getOwnVariable = key => fromHost(host.getLocalMeta(key));
                target.spawn = (position, settings) => {
                    const pos = xyz(position);
                    // MiNT can apply the destination and heading in the same spawn. Validate
                    // everything before despawning a living player, including option getters.
                    let spawn;
                    if (settings !== undefined) {
                        options(settings, ['dimension', 'heading']);
                        spawn = {};
                        if ('dimension' in settings) spawn.dimension = toDimension(settings.dimension);
                        if ('heading' in settings) {
                            spawn.heading = settings.heading;
                            if (!Number.isFinite(spawn.heading)) throw new TypeError('Spawn heading must be finite');
                        }
                    }
                    if (!host.valid) throw new Error('Cannot spawn a disconnected player');
                    // Despawn also cancels pending spawns/model changes; it is a no-op before the first spawn.
                    if (!host.isDead) host.despawn();
                    spawnVitals.set(host, {});
                    try {
                        if (spawn) host.spawn(pos, spawn);
                        else host.spawn(pos);
                    } catch (error) {
                        spawnVitals.delete(host);
                        throw error;
                    }
                };
                target.putIntoVehicle = (vehicle, seat) => {
                    if (!Number.isInteger(seat) || seat < 0 || seat > 15) throw new RangeError('RAGE seat must be 0 through 15');
                    host.setIntoVehicle(unwrap(vehicle), seat + 1);
                };
                target.removeFromVehicle = () => {
                    if (!host.valid) throw new Error('Cannot remove a disconnected player from a vehicle');
                    if (typeof host.removeFromVehicle !== 'function') return unsupported('player.removeFromVehicle', 'update the MiNT server and runtime modules together');
                    host.removeFromVehicle();
                };
                target.call = (name, args = []) => {
                    checkCall(name, args);
                    return hooks.call ? hooks.call(host, name, args) : host.emit(name, ...toHost(args));
                };
                target.callUnreliable = (name, args = []) => {
                    checkCall(name, args);
                    if (!host.valid) throw new Error('Cannot send an event to a disconnected player');
                    return hooks.callUnreliable ? hooks.callUnreliable(host, name, args)
                        : mint.emitClientUnreliable(host, name, ...toHost(args));
                };
                for (const [name, call] of [['callToStreamed', 'call'], ['callToStreamedUnreliable', 'callUnreliable']]) {
                    target[name] = (includeSelf, event, args = []) => {
                        boolean(includeSelf);
                        checkCall(event, args);
                        const recipients = target.streamedPlayers;
                        if (includeSelf) recipients.push(target);
                        for (const player of recipients) player[call](event, args);
                    };
                }
                target.callProc = (name, ...args) => hooks.callProc ? hooks.callProc(host, name, args)
                    : host.emitRpc(name, ...toHost(args)).then(fromHost);
                if (hooks.hasPendingRpc) target.hasPendingRpc = name => hooks.hasPendingRpc(host, name);
                if (hooks.cancelPendingRpc) target.cancelPendingRpc = name => hooks.cancelPendingRpc(host, name);
                target.invoke = (hash, ...args) => hooks.invoke ? hooks.invoke(host, hash, args) : unsupported('player.invoke transport');
                target.outputChatBox = message => {
                    chatText(message);
                    if (!hooks.outputChatBox) return unsupported('player.outputChatBox transport');
                    hooks.outputChatBox(host, message);
                };
                target.notify = message => {
                    if (!hooks.notify) return unsupported('player.notify transport');
                    hooks.notify(host, message);
                };
                target.giveWeapon = (weapon, ammo) => {
                    for (const hash of Array.isArray(weapon) ? weapon : [weapon]) host.giveWeapon(hash, ammo, false);
                };
                target.playAnimation = (dict, name, speed = 8, flag = 0) => host.playAnimation(dict, name, speed, -8, -1, flag);
                for (const name of ['kick', 'removeWeapon', 'removeAllWeapons', 'getWeaponAmmo', 'setWeaponAmmo',
                    'getClothes', 'setClothes', 'getProp', 'setProp', 'clearProp', 'setFaceFeature', 'setHeadBlendData',
                    'setEyeColor', 'getEyeColor', 'playScenario', 'clearDecorations']) method(name);
                const setProp = target.setProp;
                target.setProp = (...args) => {
                    if (args[1] !== -1) return setProp(...args);
                    const [component, , texture] = toHost(args);
                    if (!Number.isInteger(texture)) throw new TypeError('Prop texture must be an integer');
                    integer(texture, 0, 255, 'Prop texture');
                    return target.clearProp(component);
                };
                // Explicit MiNT extensions: collection-relative clothing and synchronized weapon customization.
                for (const name of ['getDlcClothes', 'setDlcClothes', 'getDlcProp', 'setDlcProp',
                    'hasWeapon', 'hasWeaponComponent', 'removeWeaponComponent', 'setWeaponTintIndex']) method(name);
                method('giveWeaponComponent', 'addWeaponComponent');
                method('getFaceFeature', 'getFaceFeatureScale');
                method('setHeadBlend', 'setHeadBlendData');
                method('setDecoration', 'addDecoration');
                target.removeDecoration = (decoration, collection) => host.removeDecoration(collection, decoration);
                method('getDecorations');
                target.getDecoration = () => unsupported('player.getDecoration: RAGE return contract is not mapped; use player.getDecorations() for the MiNT Player.getDecorations() list');
                target.getHeadBlend = () => {
                    const value = host.getHeadBlendData();
                    return { shapes: [value.shapeFirstID, value.shapeSecondID, value.shapeThirdID],
                        skins: [value.skinFirstID, value.skinSecondID, value.skinThirdID],
                        shapeMix: value.shapeMix, skinMix: value.skinMix, thirdMix: value.thirdMix };
                };
                target.updateHeadBlend = (shapeMix, skinMix, thirdMix) => {
                    const { shapes, skins } = target.getHeadBlend();
                    return host.setHeadBlendData(...shapes, ...skins, shapeMix, skinMix, thirdMix);
                };
                target.setHairColor = (color, highlight) => {
                    integer(color, 0, 63, 'Hair color'); integer(highlight, 0, 63, 'Hair highlight');
                    host.setHairColor(color); host.setHairHighlightColor(highlight);
                };
                for (const name of ['hairColor', 'hairHighlightColor', 'eyeColor']) {
                    const suffix = name[0].toUpperCase() + name.slice(1);
                    Object.defineProperty(target, name, { enumerable: true,
                        get: () => host[`get${suffix}`](), set: value => host[`set${suffix}`](value) });
                }
                target.setHeadOverlay = (id, values) => {
                    integer(id, 0, 12, 'Overlay');
                    if (!Array.isArray(values) || values.length !== 4) throw new TypeError('Head overlay requires [index, opacity, color, secondColor]');
                    const [index, opacity, color, secondColor] = values;
                    integer(index, 0, 255, 'Overlay index'); number(opacity, 0, 1, 'Opacity');
                    integer(color, 0, 255, 'Overlay color'); integer(secondColor, 0, 255, 'Overlay second color');
                    if (!host.setHeadOverlay(id, index, opacity)) return false;
                    return host.setHeadOverlayColor(id, overlayColorType(id), color, secondColor);
                };
                target.getHeadOverlay = id => {
                    const value = host.getHeadOverlay(id);
                    return [value.index, value.opacity, value.colorIndex, value.secondColorIndex];
                };
                target.setCustomization = (gender, ...args) => {
                    boolean(gender);
                    if (args.length !== 13) throw new TypeError('setCustomization requires all appearance arguments');
                    const blend = args.slice(0, 9), [eye, hair, highlight, features] = args.slice(9);
                    blend.slice(0, 6).forEach(value => integer(value, 0, 255, 'Head blend ID'));
                    blend.slice(6).forEach(value => number(value, 0, 1, 'Head blend mix'));
                    integer(eye, 0, 31, 'Eye color'); integer(hair, 0, 63, 'Hair color'); integer(highlight, 0, 63, 'Hair highlight');
                    if (!Array.isArray(features) || features.length !== 20) throw new TypeError('Face features require 20 numbers');
                    for (const value of features) number(value, -1, 1, 'Face feature');
                    host.model = gender ? 1885233650 : 2627665880;
                    host.removeAllWeapons();
                    host.setHeadBlendData(...blend); host.setEyeColor(eye); target.setHairColor(hair, highlight);
                    features.forEach((value, index) => host.setFaceFeature(index, value));
                };
                for (const name of ['enableVoiceTo', 'disableVoiceTo']) target[name] = (other, distance) => hooks[name]
                    ? hooks[name](host, unwrap(other), distance) : unsupported(`player.${name}: voice bridge`);
                Object.defineProperty(target, 'voiceListeners', { enumerable: true,
                    get: () => hooks.voiceListeners ? hooks.voiceListeners(host).map(wrap) : unsupported('player.voiceListeners: voice bridge') });
                target.stopAnimation = () => host.clearTasks();
            }
        }
        if (!server && (kind === 'players' || kind === 'peds')) {
            clientPed.calls.set(target, dispatchNative);
            if (kind === 'peds') {
                Object.defineProperty(target, 'vehicle', { enumerable: true, get: () => {
                    if (disposed || !host.valid || !host.scriptID) return null;
                    return pools.vehicles.atHandle(native('getVehiclePedIsIn', false));
                } });
            }
            target.getDeadPickupCoords = (x, y) => new Vector3(native('getDeadPedPickupCoords', x, y));
            target.getDefensiveAreaPosition = flag => new Vector3(native('getPedDefensiveAreaPosition', flag));
            target.getExtractedDisplacement = worldSpace => new Vector3(native('getPedExtractedDisplacement', worldSpace));
            target.getParachuteTintIndex = () => native('getPedParachuteTintIndex')[1];
            target.setHelmetPropIndex = index => native('setPedHelmetPropIndex', index, true);
            // Some RAGE scripts pass a legacy blend time. GTA accepts only the ped handle.
            target.clearFacialIdleAnimOverride = () => native('clearFacialIdleAnimOverride');
            target.taskJump = usePlayerLaunch => native('taskJump', usePlayerLaunch, false, false);
            target.taskSkyDive = () => native('taskSkyDive', false);
            target.taskShuffleToNextVehicleSeat = vehicle => native('taskShuffleToNextVehicleSeat', vehicle, false);
            for (const [name, key] of Object.entries({
                getArmour: 'getPedArmour', setArmour: 'setPedArmour',
                getConfigFlag: 'getPedConfigFlag', isComponentVariationValid: 'isPedComponentVariationValid',
                getWeaponAmmo: 'getAmmoInPedWeapon',
                getStealthMovement: 'getPedStealthMovement', isDiving: 'isPedDiving',
                setComponentVariation: 'setPedComponentVariation', getDrawableVariation: 'getPedDrawableVariation',
                getTextureVariation: 'getPedTextureVariation', getPaletteVariation: 'getPedPaletteVariation',
                setPropIndex: 'setPedPropIndex', getPropIndex: 'getPedPropIndex', getPropTextureIndex: 'getPedPropTextureIndex',
                clearProp: 'clearPedProp', setFaceFeature: 'setPedMicroMorph', setHairColor: 'setPedHairTint',
                getBoneIndex: 'getPedBoneIndex', setHeadOverlayColor: 'setPedHeadOverlayTint',
                giveWeaponComponent: 'giveWeaponComponentToPed',
                removeWeaponComponent: 'removeWeaponComponentFromPed', setWeaponTintIndex: 'setPedWeaponTintIndex',
                getWeaponTintIndex: 'getPedWeaponTintIndex', setDecoration: 'addPedDecorationFromHashes',
                clearDecorations: 'clearPedDecorations',
                setCapsule: 'setPedCapsule', setConfigFlag: 'setPedConfigFlag',
                setRelationshipGroupHash: 'setPedRelationshipGroupHash', cloneToTarget: 'clonePedToTarget',
                getNumberOfTextureVariations: 'getNumberOfPedTextureVariations',
                getNumberOfDrawableVariations: 'getNumberOfPedDrawableVariations',
                getNumberOfPropDrawableVariations: 'getNumberOfPedPropDrawableVariations',
                getNumberOfPropTextureVariations: 'getNumberOfPedPropTextureVariations',
                getHeadOverlayValue: 'getPedHeadOverlay', setEyeColor: 'setHeadBlendEyeColor', clearAllProps: 'clearAllPedProps',
                isClimbing: 'isPedClimbing', isFalling: 'isPedFalling', isFatallyInjured: 'isPedFatallyInjured',
                isActiveInScenario: 'isPedActiveInScenario',
                isWalking: 'isPedWalking', isRunning: 'isPedRunning',
                setDefaultComponentVariation: 'setPedDefaultComponentVariation',
                isInAnyVehicle: 'isPedInAnyVehicle', isInMeleeCombat: 'isPedInMeleeCombat',
                isJumping: 'isPedJumping', isShooting: 'isPedShooting', isSwimming: 'isPedSwimming',
                isSprinting: 'isPedSprinting', isOnAnyBike: 'isPedOnAnyBike',
                isDucking: 'isPedDucking', isGettingIntoAVehicle: 'isPedGettingIntoAVehicle', isInjured: 'isPedInjured',
                isSwimmingUnderWater: 'isPedSwimmingUnderWater', isVaulting: 'isPedVaulting',
                getVehicleIsTryingToEnter: 'getVehiclePedIsTryingToEnter',
                setBlockingOfNonTemporaryEvents: 'setBlockingOfNonTemporaryEvents',
                setCanRagdoll: 'setPedCanRagdoll',
                setCanRagdollFromPlayerImpact: 'setPedCanRagdollFromPlayerImpact',
                setCombatAbility: 'setPedCombatAbility', setCombatAttributes: 'setPedCombatAttributes',
                setCombatMovement: 'setPedCombatMovement', setFleeAttributes: 'setPedFleeAttributes',
                setRagdollOnCollision: 'setPedRagdollOnCollision',
                setMovementClipset: 'setPedMovementClipset', resetMovementClipset: 'resetPedMovementClipset',
                setStrafeClipset: 'setPedStrafeClipset', resetStrafeClipset: 'resetPedStrafeClipset',
                clearTasks: 'clearPedTasks', clearTasksImmediately: 'clearPedTasksImmediately',
                clearSecondaryTask: 'clearPedSecondaryTask', playFacialAnim: 'playFacialAnim',
                setAmmoInClip: 'setAmmoInClip', setEnableHandcuffs: 'setEnableHandcuffs',
                setIntoVehicle: 'setPedIntoVehicle', setMoveRateOverride: 'setPedMoveRateOverride', setToRagdoll: 'setPedToRagdoll',
                stopAnimTask: 'stopAnimTask',
                taskStartScenarioInPlace: 'taskStartScenarioInPlace', taskCombatPed: 'taskCombatPed',
                taskCombat: 'taskCombatPed', taskWanderStandard: 'taskWanderStandard',
                taskTurnToFace: 'taskTurnPedToFaceEntity', taskTurnToFaceCoord: 'taskTurnPedToFaceCoord',
                taskGoToCoordAnyMeans: 'taskGoToCoordAnyMeans', taskGoStraightToCoord: 'taskGoStraightToCoord',
                taskLeaveVehicle: 'taskLeaveVehicle',
                taskOpenVehicleDoor: 'taskOpenVehicleDoor', taskVehicleDriveToCoordLongrange: 'taskVehicleDriveToCoordLongrange',
                taskPlaneLand: 'taskPlaneLand', taskPlaneChase: 'taskPlaneChase',
                taskSlideToCoordHdgRate: 'taskPedSlideToCoordHdgRate',
                taskFollowToOffsetOf: 'taskFollowToOffsetOfEntity', taskLeaveAnyVehicle: 'taskLeaveAnyVehicle',
                taskPlayAnimAdvanced: 'taskPlayAnimAdvanced', taskStartScenarioAtPosition: 'taskStartScenarioAtPosition',
                taskSwapWeapon: 'taskSwapWeapon',
                taskMoveNetwork: 'taskMoveNetworkByName', taskWarpIntoVehicle: 'taskWarpPedIntoVehicle',
            })) nativeMethod(name, key);
            target.isEvasiveDiving = (evadingEntity = 0) => native('isPedEvasiveDiving', evadingEntity)[0];
            target.setUsingActionMode = (enabled, duration, action = null) =>
                native('setPedUsingActionMode', enabled, duration, action === 0 ? null : action);
            target.taskEnterVehicle = (vehicle, timeout, seat, speed, flags, clipset = null) => {
                // Legacy mods use 0 or 1 for the optional entry clipset name.
                if (clipset === 0 || clipset === 1) clipset = null;
                if (clipset !== null && typeof clipset !== 'string') throw new TypeError('Expected an entry clipset name');
                return native('taskEnterVehicle', vehicle, timeout, seat, speed, flags, clipset);
            };
            target.taskGoToCoordAndAimAtHatedEntitiesNearCoord = (x, y, z, aimX, aimY, aimZ, speed, shoot,
                stopDistance, noRoadsDistance, useNavMesh, navFlags, taskFlags, firingPattern) =>
                native('taskGoToCoordAndAimAtHatedEntitiesNearCoord', x, y, z, aimX, aimY, aimZ, speed, shoot,
                    stopDistance, noRoadsDistance, useNavMesh, navFlags,
                    typeof taskFlags === 'boolean' ? Number(taskFlags) : taskFlags,
                    integer(firingPattern, -0x80000000, 0xffffffff, 'Firing pattern') >>> 0);
            target.taskSlideToCoord = (x, y, z, heading, speed = 0.75) =>
                native('taskPedSlideToCoord', x, y, z, heading, speed);
            target.taskPlaneMission = (plane, targetVehicle, targetPed, x, y, z, mission, speed, radius, heading,
                altitude, minAltitude, precise = true) =>
                native('taskPlaneMission', plane, targetVehicle, targetPed, x, y, z, mission, speed, radius, heading,
                    altitude, minAltitude, boolean(precise));
            // Some legacy clients pass the isInAnyVehicle flag here. The
            // sitting query only accepts a ped and excludes pending entry.
            target.isSittingInAnyVehicle = () => native('isPedSittingInAnyVehicle');
            target.taskPlayAnim = (dict, name, blendIn, blendOut, duration, flags, startPhase, phaseControlled, ikFlags, allowOverride) =>
                native('taskPlayAnim', dict, name, blendIn, blendOut, duration, flags, startPhase, phaseControlled,
                    typeof ikFlags === 'boolean' ? Number(ikFlags) : integer(ikFlags, -0x80000000, 0x7fffffff, 'Animation IK flags'), allowOverride);
            target.taskFollowNavMeshToCoord = (x, y, z, speed, timeout, radius, persistFollowing, heading) =>
                native('taskFollowNavMeshToCoord', x, y, z, speed, timeout, radius,
                    typeof persistFollowing === 'boolean' ? Number(persistFollowing) : persistFollowing, heading);
            target.getAmmoInClip = weapon => native('getAmmoInClip', weapon)[1];
            target.getBoneCoords = (bone, x = 0, y = 0, z = 0) => new Vector3(native('getPedBoneCoords', bone, x, y, z));
            target.applyDamageTo = (damage, armourFirst) => native('applyDamageToPed', damage, armourFirst, 0, 0);
            target.taskParachute = (enabled, precise = false) => native('taskParachute', enabled, precise);
            target.taskUseMobilePhone = (enabled, mode = 0) => native('taskUseMobilePhone',
                typeof enabled === 'number' ? Boolean(integer(enabled, 0, 1, 'Phone toggle')) : boolean(enabled), mode);
            target.setProp = (component, drawable, texture, attach = true) => drawable === -1
                ? native('clearPedProp', component)
                : native('setPedPropIndex', component, drawable, texture,
                    typeof attach === 'number' ? Boolean(integer(attach, 0, 1, 'Prop attachment')) : boolean(attach));
            target.clone = (heading, networked = false, scriptHost = false) => {
                number(heading, -Infinity, Infinity, 'Clone heading');
                const cloned = native('clonePed', boolean(networked), boolean(scriptHost), true);
                if (!cloned) throw new Error('GTA could not clone the ped');
                // Current GTA copies heading; RAGE accepts an explicit heading separately.
                hooks.native('setEntityHeading', cloned, heading);
                return cloned;
            };
            target.playAmbientSpeech = (speech, parameter, voice = false) => native('playPedAmbientSpeechNative', speech, parameter, voice);
            target.giveWeapon = (weapon, ammo, equipNow = true) => native('giveWeaponToPed', weapon, ammo, false, equipNow);
            target.setHeadBlendData = (...args) => {
                // Uninitialized CEF sliders can arrive as null or undefined before their first change.
                if (args.length === 10 && (args[6] == null || args[7] == null || args[8] == null)) {
                    warn(types[kind] + '.setHeadBlendData', 'Missing blend weights default to 0. Initialize each weight in the range 0..1.');
                    args[6] ??= 0;
                    args[7] ??= 0;
                    args[8] ??= 0;
                }
                return dispatchNative('setPedHeadBlendData', args);
            };
            target.setHeadOverlay = (id, index, opacity, color, secondColor) => {
                if (Number.isInteger(opacity) && opacity > 1 && opacity <= 100) {
                    warn(types[kind] + '.setHeadOverlay', 'Interpreting integer opacity above 1 as a percentage. Pass a value in the range 0..1.');
                    opacity /= 100;
                }
                integer(id, 0, 12, 'Overlay'); integer(index, 0, 255, 'Overlay index'); number(opacity, 0, 1, 'Opacity');
                if (color !== undefined || secondColor !== undefined) {
                    integer(color, 0, 255, 'Overlay color'); integer(secondColor, 0, 255, 'Overlay second color');
                }
                native('setPedHeadOverlay', id, index, opacity);
                if (color !== undefined) native('setPedHeadOverlayTint', id, overlayColorType(id), color, secondColor);
            };
        }
        if (kind === 'vehicles') {
            for (const [name, key] of Object.entries({ numberPlateType: 'numberPlateIndex',
                engineHealth: 'engineHealth', bodyHealth: 'bodyHealth', livery: 'livery' })) {
                property(name, key, undefined, undefined, () => server);
            }
            if (server) {
                property('heading', 'rot', value => degrees(value.z), undefined, () => false);
                property('numberPlate', 'numberPlateText');
                property('engine', 'engineOn');
                property('locked', 'lockState', value => value !== 0 && value !== 1,
                    value => value ? mint.VehicleLockState?.Locked ?? 2 : mint.VehicleLockState?.Unlocked ?? 1);
            } else {
                const skipExplosion = (method, args) => {
                    if (disposed || !host.valid) throw new Error('Cannot explode a removed vehicle');
                    return skipVehicleExplosion(warn, method, host, ...args);
                };
                target.explode = (...args) => skipExplosion('explode', args.length ? args : [true, false]);
                target.explodeInCutscene = (...args) => skipExplosion('explodeInCutscene', args);
                target.setTimedExplosion = (...args) => skipExplosion('setTimedExplosion', args.map(unwrap));
                for (const [name, get, validate] of [
                    ['numberPlate', () => native('getVehicleNumberPlateText'), value => {
                        if (typeof value !== 'string' || value.length > 8 || value.includes('\0')) {
                            throw new TypeError('Vehicle number plate must be a string of at most 8 characters without NUL');
                        }
                        return value;
                    }],
                    ['engine', () => host.engineOn, boolean],
                    ['locked', () => host.lockState !== 0 && host.lockState !== 1, boolean],
                ]) Object.defineProperty(target, name, { enumerable: true, get, set: value => {
                    if (!owned.has(host)) return unsupported(`vehicle.${name} setter on this host`);
                    setVehicleVisual(host, name, validate(value));
                } });
            }
            if (server) {
                property('dead', 'destroyed', undefined, undefined, () => false);
                target.explode = () => {
                    if (!host.valid) throw new Error('Cannot explode a removed vehicle');
                    if (typeof host.explode !== 'function') return unsupported('vehicle.explode', 'update the MiNT server and runtime modules together');
                    host.explode();
                };
                for (const [name, key] of Object.entries({ pearlescentColor: 'pearlColor', trimColor: 'interiorColor',
                    wheelColor: 'wheelColor', dashboardColor: 'dashboardColor', windowTint: 'windowTint',
                    dirtLevel: 'dirtLevel', customTires: 'customTires', petrolTankHealth: 'petrolTankHealth',
                    siren: 'sirenActive' })) property(name, key);
                property('movable', 'frozen', value => !value, value => !boolean(value));
                property('velocity', 'velocity', value => new Vector3(value), undefined, () => false);
                Object.defineProperty(target, 'wheelType', { enumerable: true,
                    get: () => host.wheelType, set: value => host.setWheels(value, host.frontWheels) });
                Object.defineProperty(target, 'neonEnabled', { enumerable: true,
                    get: () => Object.values(host.neon).some(Boolean),
                    set: value => { boolean(value); host.neon = { left: value, right: value, front: value, back: value }; } });
                for (const name of ['repair', 'getMod', 'setMod', 'getExtra', 'setExtra']) method(name);
                target.setOccupant = (seat, player) => {
                    const subject = unwrap(player);
                    if (!(subject instanceof mint.Player) || !subject.valid || !host.valid) {
                        throw new TypeError('setOccupant requires a valid player and vehicle');
                    }
                    wrap(subject).putIntoVehicle(target, seat);
                };
                target.getOccupant = seat => {
                    if (!Number.isInteger(seat) || seat < 0 || seat > 15) throw new RangeError('RAGE seat must be 0 through 15');
                    return seat === 0 ? wrap(host.driver) : wrap(host.passengers[seat + 1]);
                };
                target.getOccupants = () => [...new Set([host.driver, ...Object.values(host.passengers)])].filter(Boolean).map(wrap);
                target.setPaint = (primaryType, primaryColor, secondaryType, secondaryColor) => {
                    if (typeof host.setPaint !== 'function') return unsupported('vehicle.setPaint requires an updated MiNT server');
                    host.setPaint(integer(primaryType, 0, 6, 'Primary paint'), integer(primaryColor, 0, 255, 'Primary index'),
                        integer(secondaryType, 0, 6, 'Secondary paint'), integer(secondaryColor, 0, 255, 'Secondary index'));
                };
                target.getPaint = slot => {
                    const key = integer(slot, 0, 1, 'Paint slot') === 0 ? 'primaryPaintType' : 'secondaryPaintType';
                    if (!(key in host)) return unsupported('vehicle.getPaint requires an updated MiNT server');
                    return host[key];
                };
                target.setColor = (primary, secondary) => {
                    integer(primary, 0, 255, 'Primary color'); integer(secondary, 0, 255, 'Secondary color');
                    host.primaryColor = primary; host.secondaryColor = secondary;
                };
                target.getColor = color => host[integer(color, 0, 1, 'Color slot') === 0 ? 'primaryColor' : 'secondaryColor'];
                target.setColorRGB = (r1, g1, b1, r2, g2, b2) => {
                    const primary = rgba([r1, g1, b1]), secondary = rgba([r2, g2, b2]);
                    host.customPrimaryColor = primary; host.customSecondaryColor = secondary;
                };
                target.getColorRGB = slot => {
                    const key = integer(slot, 0, 1, 'Color slot') === 0 ? 'customPrimaryColor' : 'customSecondaryColor';
                    try { const { r, g, b } = host[key]; return [r, g, b]; }
                    catch (error) {
                        if (error.message === `Vehicle.${key} is unavailable on the server`) return null;
                        throw error;
                    }
                };
                for (const [name, key] of [['NeonColor', 'neonColor'], ['TyreSmokeColor', 'tireSmokeColor']]) {
                    target[`set${name}`] = (r, g, b) => { host[key] = rgba([r, g, b]); };
                    target[`get${name}`] = () => { const { r, g, b } = host[key]; return [r, g, b]; };
                }
            } else {
                clientVehicle.calls.set(target, dispatchNative);
                const handlingField = key => {
                    if (typeof key !== 'string' || !Object.hasOwn(vehicleHandlingFields, key)) {
                        return unsupported('vehicle handling field requires a supported RAGE field name');
                    }
                    if (!host.valid || !Number.isInteger(host.scriptID) || host.scriptID <= 0) {
                        throw new Error('Vehicle must be valid and streamed in before accessing handling');
                    }
                    const field = vehicleHandlingFields[key], handling = host.handling;
                    if (!handling || !(field in handling)) return unsupported(`vehicle handling ${key}: MiNT field is unavailable`);
                    return [handling, field];
                };
                target.getHandling = key => { const [handling, field] = handlingField(key); return handling[field]; };
                target.setHandling = (key, value) => {
                    const [handling, field] = handlingField(key);
                    // Preserve factory gear counts that MiNT can read but cannot write back unchanged.
                    if (field === 'initialDriveGears' && Number.isInteger(value) && value > 7 && value <= 255
                        && value === handling[field]) return;
                    // RAGE already uses GTA runtime units here, including radians and scaled biases, not handling.meta units.
                    handling[field] = field === 'initialDriveGears' ? integer(value, 0, 7, 'Vehicle handling gears')
                        : number(value, -3.402823466e38, 3.402823466e38, `Vehicle handling ${key}`);
                };
                for (const [name, key] of Object.entries({
                    setColours: 'setVehicleColours',
                    setModColor1: 'setVehicleModColor1', setModColor2: 'setVehicleModColor2',
                    setCustomPrimaryColour: 'setVehicleCustomPrimaryColour', setCustomSecondaryColour: 'setVehicleCustomSecondaryColour',
                    setExtraColours: 'setVehicleExtraColours',
                    setNeonLightEnabled: 'setVehicleNeonEnabled', isNeonLightEnabled: 'getVehicleNeonEnabled',
                    setNeonLightsColour: 'setVehicleNeonColour',
                    setTyreSmokeColor: 'setVehicleTyreSmokeColor',
                    setDoorOpen: 'setVehicleDoorOpen', setDoorShut: 'setVehicleDoorShut', setDoorBroken: 'setVehicleDoorBroken',
                    setDoorControl: 'setVehicleDoorControl', getDoorAngleRatio: 'getVehicleDoorAngleRatio',
                    isDoorDamaged: 'isVehicleDoorDamaged', isDoorFullyOpen: 'isVehicleDoorFullyOpen',
                    setWindowTint: 'setVehicleWindowTint', rollDownWindow: 'rollDownWindow', rollDownWindows: 'rollDownWindows',
                    rollUpWindow: 'rollUpWindow', smashWindow: 'smashVehicleWindow', fixWindow: 'fixVehicleWindow',
                    isWindowIntact: 'isVehicleWindowIntact', getMod: 'getVehicleMod',
                    setModKit: 'setVehicleModKit', setExtra: 'setVehicleExtra', isExtraTurnedOn: 'isVehicleExtraTurnedOn',
                    setEngineOn: 'setVehicleEngineOn', setFixed: 'setVehicleFixed', setDirtLevel: 'setVehicleDirtLevel',
                    getDirtLevel: 'getVehicleDirtLevel', getAcceleration: 'getVehicleAcceleration',
                    getMaxBraking: 'getVehicleMaxBraking', getMaxTraction: 'getVehicleMaxTraction',
                    isOnAllWheels: 'isVehicleOnAllWheels', setLights: 'setVehicleLights',
                    setReduceGrip: 'setVehicleReduceGrip', setTyresCanBurst: 'setVehicleTyresCanBurst',
                    startHorn: 'startVehicleHorn', enableCargobobHook: 'createPickUpRopeForCargobob',
                    setWheelType: 'setVehicleWheelType', getWheelType: 'getVehicleWheelType',
                    getClass: 'getVehicleClass', getDoorLockStatus: 'getVehicleDoorLockStatus',
                    getIsEngineRunning: 'getIsVehicleEngineRunning', getModTextLabel: 'getModTextLabel',
                    getNumMods: 'getNumVehicleMods', isSirenOn: 'isVehicleSirenOn',
                    setHandbrake: 'setVehicleHandbrake', setSteerBias: 'setVehicleSteerBias',
                    setEnginePowerMultiplier: 'modifyVehicleTopSpeed', setEngineTorqueMultiplier: 'setVehicleCheatPowerIncrease',
                    setForwardSpeed: 'setVehicleForwardSpeed',
                    getEngineHealth: 'getVehicleEngineHealth', setEngineHealth: 'setVehicleEngineHealth',
                    setDeformationFixed: 'setVehicleDeformationFixed', setUndriveable: 'setVehicleUndriveable',
                    setCanBeVisiblyDamaged: 'setVehicleCanBeVisiblyDamaged', setCanBreak: 'setVehicleCanBreak',
                    setDisablePetrolTankDamage: 'setDisableVehiclePetrolTankDamage',
                    setDisablePetrolTankFires: 'setDisableVehiclePetrolTankFires',
                    setDoorBreakable: 'setDoorAllowedToBeBrokenOff', setIndicatorLights: 'setVehicleIndicatorLights',
                    setNumberPlateText: 'setVehicleNumberPlateText', setNumberPlateTextIndex: 'setVehicleNumberPlateTextIndex',
                    getNumberPlateText: 'getVehicleNumberPlateText', getNumberPlateTextIndex: 'getVehicleNumberPlateTextIndex',
                    getPaintFade: 'getVehicleEnveffScale', setPaintFade: 'setVehicleEnveffScale',
                    isAnySeatEmpty: 'areAnyVehicleSeatsFree', setDamage: 'setVehicleDamage',
                    setDoorsLocked: 'setVehicleDoorsLocked', setSiren: 'setVehicleSiren',
                    setSirenSound: 'setVehicleHasMutedSirens', toggleMod: 'toggleVehicleMod',
                })) nativeMethod(name, key);
                target.setMod = (type, index, customTires = false) => native('setVehicleMod', type, index, customTires);
                target.getModVariation = type => native('getVehicleModVariation', type) !== 0;
                target.getNumberOfPassengers = () => native('getVehicleNumberOfPassengers', false, true);
                target.getDeformationAtPos = (x, y, z) => new Vector3(native('getVehicleDeformationAtPos', x, y, z));
                target.getCargobobHookPosition = () => new Vector3(native('getAttachedPickUpHookPosition'));
                target.setAutomaticallyAttaches = (enabled, scanWithNpcDriver) => {
                    native('setVehicleAutomaticallyAttaches', boolean(enabled), boolean(scanWithNpcDriver));
                };
                target.setExclusiveDriver = (ped, index = 0) => native('setVehicleExclusiveDriver', ped, index);
                target.getTrailer = target.getVehicleTrailer = () => {
                    const [attached, trailer] = native('getVehicleTrailerVehicle', 0);
                    return attached ? trailer : 0;
                };
                target.attachToTrailer = (trailer, radius) =>
                    native('attachVehicleToTrailer', attachmentTarget(trailer, true), radius);
                target.attachToTowTruck = (vehicle, rear, x, y, z) =>
                    native('attachVehicleToTowTruck', attachmentTarget(vehicle, true), rear, x, y, z);
                target.detachFromTowTruck = vehicle => native('detachVehicleFromTowTruck', attachmentTarget(vehicle, true));
                target.isAttachedToTowTruck = vehicle => native('isVehicleAttachedToTowTruck', attachmentTarget(vehicle, true));
                target.isAttachedToCargobob = vehicle => native('isVehicleAttachedToCargobob', attachmentTarget(vehicle, true));
                // Both GTA commands take the helicopter first, while RAGE calls them on the cargo.
                for (const [method, key] of [['attachToCargobob', 'attachVehicleToCargobob'],
                    ['detachFromCargobob', 'detachVehicleFromCargobob']]) {
                    target[method] = (heli, ...args) => {
                        const cargo = nativeHandle(key);
                        return hooks.native(key, attachmentTarget(heli, true), cargo, ...args);
                    };
                }
                target.getPedInSeat = (seat, includeDead = false) => native('getPedInVehicleSeat', seat, includeDead);
                target.isSeatFree = (seat, considerEntering = false) => native('isVehicleSeatFree', seat, considerEntering);
                target.setOnGroundProperly = (height = 5) => native('setVehicleOnGroundProperly', height);
                target.setTyreBurst = (wheel, onRim = false, damage = 1000) => native('setVehicleTyreBurst', wheel, onRim, damage);
                target.getLightsState = () => {
                    const [, lightsOn, highbeamsOn] = native('getVehicleLightsState');
                    return { lightsOn, highbeamsOn };
                };
                for (const [name, nativeName, fields] of [
                    ['getColor', 'getVehicleColor', ['r', 'g', 'b']],
                    ['getModColor1', 'getVehicleModColor1', ['paintType', 'color', 'p2']],
                    ['getModColor2', 'getVehicleModColor2', ['paintType', 'color']],
                    ['getColours', 'getVehicleColours', ['colorPrimary', 'colorSecondary']],
                    ['getExtraColours', 'getVehicleExtraColours', ['pearlescentColor', 'wheelColor']],
                    ['getCustomPrimaryColour', 'getVehicleCustomPrimaryColour', ['r', 'g', 'b']],
                    ['getCustomSecondaryColour', 'getVehicleCustomSecondaryColour', ['r', 'g', 'b']],
                    ['getNeonLightsColour', 'getVehicleNeonColour', ['r', 'g', 'b']],
                    ['getTyreSmokeColor', 'getVehicleTyreSmokeColor', ['r', 'g', 'b']],
                ]) target[name] = (...args) => {
                    const values = native(nativeName, ...args);
                    return Object.fromEntries(fields.map((field, index) => [field, values[index + 1]]));
                };
            }
        }
        if (kind === 'blips') {
            property('rotation', 'heading', undefined, value => number(value, -360000, 360000, 'Blip rotation'));
            if (server) {
                const route = (players, color, scale) => {
                    if (!host.valid) throw new Error('Cannot route a removed blip');
                    if (typeof host.setRouteFor !== 'function') return unsupported('blip.routeFor requires MiNT Blip.setRouteFor');
                    const recipients = Array.isArray(players) ? players : [players];
                    for (const player of new Set(Array.from(recipients, viewPlayer))) {
                        host.setRouteFor(player, color, scale);
                    }
                };
                target.routeFor = (players, color, scale = 1) => {
                    integer(color, 0, 255, 'Route blip colour');
                    number(scale, 0.0001, 100000, 'Route scale');
                    route(players === undefined ? pools.players.toArray() : players, color, scale);
                };
                target.unrouteFor = players => route(players, null, 1);
            }
            if (!server) {
                const requireLocalBlip = () => {
                    if (disposed || !host.valid || !owned.has(host)) throw new Error('Blip must be valid and owned by this resource');
                };
                const writeBlip = (name, value) => {
                    requireLocalBlip();
                    const state = blipRanges.get(host);
                    if (state && name === 'display') {
                        state.display = value;
                        updateBlipRange(host, state);
                        return;
                    }
                    host[name] = value;
                    if (state && name === 'shortRange') updateBlipRange(host, state);
                };
                for (const [method, field] of Object.entries({
                    setRoute: 'route', setFlashes: 'flashes', setFlashesAlternate: 'flashesAlternate',
                    setAsFriendly: 'isFriendly',
                    setAsShortRange: 'shortRange', setAsMissionCreator: 'asMissionCreator', setBright: 'bright',
                    setHighDetail: 'highDetail', setShowCone: 'showCone', setShowHeadingIndicator: 'headingIndicatorVisible',
                })) target[method] = value => writeBlip(field, boolean(value));
                for (const [method, field, max] of [
                    ['setFlashInterval', 'flashInterval', 0xffffffff], ['setFlashTimer', 'flashTimer', 0xffffffff],
                    ['setSprite', 'sprite', 0xffffffff], ['setPriority', 'priority', 255],
                    ['setCategory', 'category', 99], ['setDisplay', 'display', 8],
                ]) target[method] = value => writeBlip(field, integer(value, 0, max, 'Blip ' + field));
                target.setScale = value => writeBlip('scale', number(value, 0.0001, 100000, 'Blip scale'));
                target.setRotation = value => writeBlip('heading', number(value, -360000, 360000, 'Blip rotation'));
                target.setCoords = position => writeBlip('pos', xyz(position));
                target.setPosition = (x, y, z) => target.setCoords(new Vector3(x, y, z));
                target.pulse = () => writeBlip('pulse', true);
                target.showNumberOn = value => writeBlip('number', integer(value, 0, 99, 'Blip number'));
                target.hideNumberOn = () => writeBlip('number', 0);
                target.setSecondaryColour = (r, g, b) => writeBlip('secondaryColor', rgba([r, g, b]));
                target.setNameFromTextFile = key => {
                    if (typeof key !== 'string' || key.length > 64 || key.includes('\0')) {
                        throw new TypeError('Blip GXT key must be a string of up to 64 characters without NUL');
                    }
                    writeBlip('gxtName', key);
                };
                target.setFade = (opacity, duration) => {
                    requireLocalBlip();
                    if (typeof host.fade !== 'function') return unsupported('blip.setFade requires MiNT Blip.fade');
                    host.fade(integer(opacity, 0, 255, 'Blip opacity'), integer(duration, 0, 0xffffffff, 'Blip fade duration'));
                };
                for (const [method, key] of Object.entries({
                    getHudColour: 'getBlipHudColour', getInfoIdDisplay: 'getBlipInfoIdDisplay',
                    getInfoIdEntityIndex: 'getBlipInfoIdEntityIndex', getInfoIdType: 'getBlipInfoIdType',
                    isFlashing: 'isBlipFlashing', isOnMinimap: 'isBlipOnMinimap', isMissionCreator: 'isMissionCreatorBlip',
                })) nativeMethod(method, key);
                target.setRouteColour = colour => {
                    integer(colour, 0, 255, 'Route blip colour');
                    if ('routeColorIndex' in host) return writeBlip('routeColorIndex', colour);
                    // Older hosts only expose an RGBA cache. The native takes a HUD palette index.
                    if (disposed || !owned.has(host)) return unsupported('remote blip.setRouteColour');
                    native('setBlipRouteColour', colour);
                };
                target.setColour = colour => writeBlip('color', integer(colour, 0, 0xffffffff, 'Blip colour'));
                target.setAlpha = alpha => writeBlip('alpha', integer(alpha, 0, 255, 'Blip alpha'));
                target.getAlpha = () => host.alpha;
                target.getColour = () => host.color;
                target.getSprite = () => host.sprite;
                target.isShortRange = () => host.shortRange;
                target.getCoords = () => target.position;
                target.doesExist = () => !disposed && host.valid;
            }
            if (localBlip) {
                if ('radius' in host) property('radius', 'radius', undefined, undefined, () => false);
                Object.defineProperties(target, {
                    visible: { enumerable: true,
                        get: () => blipRanges.get(host)?.visible ?? host.visible,
                        set(value) {
                            if (!owned.has(host)) return unsupported('blip.visible setter on this host');
                            boolean(value);
                            const state = blipRanges.get(host);
                            if (state) { state.visible = value; updateBlipRange(host, state); }
                            else host.visible = value;
                        },
                    },
                    drawDistance: { enumerable: true,
                        get: () => blipRanges.get(host)?.distance ?? 0,
                        set(value) {
                            if (!owned.has(host)) return unsupported('blip.drawDistance setter on this host');
                            number(value, 0, 100000, 'Blip draw distance');
                            const visible = target.visible;
                            const display = blipRanges.get(host)?.display ?? host.display;
                            if (value === 0) {
                                forgetBlipRange(host);
                                if (display !== undefined && host.display !== display) host.display = display;
                                host.visible = visible;
                                return;
                            }
                            const state = { distance: value, visible, display };
                            blipRanges.set(host, state);
                            if (!hooks.disableFrameLoops && blipRangeTick === undefined)
                                blipRangeTick = mint.everyTick(tickBlipRanges);
                            updateBlipRange(host, state);
                        },
                    },
                });
            }
            for (const name of ['color', 'name', 'scale', 'sprite', 'route']) if (name in host) property(name);
            // Legacy numeric flags are truth values, not a blip visibility distance.
            if ('shortRange' in host) property('shortRange', 'shortRange', undefined,
                value => Number.isFinite(value) ? Boolean(value) : boolean(value));
        }
        if (kind === 'markers') {
            property('scale', 'scale', value => value.x, value => xyz(value));
            property('color', 'color', value => [value.r, value.g, value.b, value.a], rgba);
            property('direction', 'dir', value => new Vector3(value), xyz);
        }
        if (kind === 'checkpoints') {
            // MiNT permits a local visual nextPos override on remote checkpoints too.
            property('destination', 'nextPos', value => value === undefined
                ? unsupported('checkpoint.destination requires MiNT Checkpoint.nextPos') : new Vector3(value),
            xyz, () => 'nextPos' in host);
        }
        if (server && (kind === 'markers' || kind === 'checkpoints')) {
            const setVisibleFor = (player, visible) => {
                if (!host.valid) throw new Error('Cannot change visibility of a removed entity');
                if (typeof host.setVisibleFor !== 'function') return unsupported('per-player visibility requires MiNT setVisibleFor');
                host.setVisibleFor(viewPlayer(player), visible);
            };
            target.showFor = player => setVisibleFor(player, true);
            target.hideFor = player => setVisibleFor(player, false);
            target.getColor = () => {
                const { r, g, b, a } = host.color;
                return [r, g, b, a];
            };
            target.setColor = (r, g, b, a = 255) => { host.color = rgba([r, g, b, a]); };
        }
        if (kind === 'checkpoints' || kind === 'colshapes') method('isPointWithin', 'isPointIn');
        if (kind === 'labels') {
            property('text'); property('color', 'color', value => [value.r, value.g, value.b, value.a], rgba);
            property('font', 'font', undefined, labelFont);
            property('drawDistance', 'streamingDistance', undefined, undefined, () => false);
            Object.defineProperty(target, 'los', { enumerable: true,
                get: () => (localMetadata() ? host.getMeta(labelLosKey) : host.getSyncedMeta(labelLosKey)) === true,
                set(value) {
                    boolean(value);
                    if (!server && !owned.has(host)) return unsupported('remote label.los mutation');
                    if (value && !server && typeof host.hideThisFrame !== 'function') {
                        return unsupported('label LOS requires MiNT TextLabel.hideThisFrame');
                    }
                    if (server) host.setSyncedMeta(labelLosKey, value);
                    else host.setMeta(labelLosKey, value);
                    hooks.labelLosChanged?.(host);
                },
            });
        }
        if (kind === 'pickups') {
            property('value', 'amount');
            property('model', 'pickupType', undefined, undefined, () => false);
            property('pickupHash', 'pickupType', undefined, undefined, () => false);
        }
        if (kind === 'players') {
            const methods = new Map();
            // shortcut: Built-in prototypes materialize on first wrap; register eagerly if a gamemode saves originals before any player exists.
            for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(target))) {
                if (typeof descriptor.value !== 'function') continue;
                methods.set(name, descriptor.value);
                delete target[name];
                if (registeredPlayerMethods.has(name)) continue;
                registeredPlayerMethods.add(name);
                if (Object.hasOwn(Player.prototype, name)) continue;
                Object.defineProperty(Player.prototype, name, {
                    configurable: true, enumerable: descriptor.enumerable, writable: true,
                    value: function (...args) {
                        const method = playerMethods.get(this)?.get(name);
                        if (!method) {
                            if (disposed) throw new Error('MiNT RAGE entity bridge has been disposed');
                            throw new TypeError('Player method requires a player from this active bridge');
                        }
                        return method(...args);
                    },
                });
            }
            playerMethods.set(target, methods);
            Object.setPrototypeOf(target, Player.prototype);
        }
        return target;
    }

    function removePlayerBlip(host) {
        const handle = playerBlips.get(host);
        if (handle === undefined) return;
        hooks.native('removeBlip', [handle]);
        playerBlips.delete(host);
        if (!playerBlips.size) {
            mint.off('gameEntityDestroy', removePlayerBlip);
            mint.off('baseObjectRemove', removePlayerBlip);
        }
    }

    function rgba(value = [255, 255, 255, 255]) {
        if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4)
            || ![...value].every(component => Number.isInteger(component) && component >= 0 && component <= 255)) {
            throw new TypeError('Color must be an RGB or RGBA byte array');
        }
        return { r: value[0], g: value[1], b: value[2], a: value[3] ?? 255 };
    }
    function vehicleColor(value) {
        if (!Array.isArray(value) || value.length !== 2) throw new TypeError('Vehicle color requires two palette IDs or two RGB arrays');
        if (Array.isArray(value[0]) || Array.isArray(value[1])) {
            return [...value].map(color => {
                if (!Array.isArray(color) || color.length !== 3) throw new TypeError('Vehicle color requires two RGB byte arrays');
                return [...color].map(component => integer(component, 0, 255, 'Vehicle RGB component'));
            });
        }
        return [...value].map(color => integer(color, 0, 255, 'Vehicle palette color'));
    }
    function forgetPedSetup(host) {
        if (!pendingPedSetup.delete(host) || pendingPedSetup.size) return;
        mint.off('gameEntityCreate', applyPedSetup);
        mint.off('baseObjectRemove', forgetPedSetup);
    }
    function deferPedSetup(host, name, args) {
        // Keep only initial appearance and a persistent idle loop. A delayed one-shot
        // action, query or remote ped mutation would have different gameplay semantics.
        const state = pendingPedSetup.get(host) ?? { components: new Map(), props: new Map() };
        switch (name) {
            case 'setEntityLodDist':
                state.lod = integer(args[0], -0x80000000, 0x7fffffff, 'LOD distance');
                break;
            case 'setPedDefaultComponentVariation':
                state.reset = true;
                state.components.clear();
                break;
            case 'setPedComponentVariation':
                if (args.length !== 4 || !args.every(Number.isInteger)) throw new TypeError('Expected four component integers');
                state.components.set(integer(args[0], 0, 11, 'Component slot'), args);
                break;
            case 'setPedPropIndex':
                if (args.length !== 4 || !args.slice(0, 3).every(Number.isInteger) || typeof args[3] !== 'boolean') {
                    throw new TypeError('Expected three prop integers and an attachment flag');
                }
                state.props.set(integer(args[0], 0, 12, 'Prop slot'), args);
                break;
            case 'clearPedProp':
                state.props.set(integer(args[0], 0, 12, 'Prop slot'), null);
                break;
            case 'clearAllPedProps':
                state.clearProps = true;
                state.props.clear();
                break;
            case 'taskPlayAnim':
                if (args[4] !== -1 || !Number.isInteger(args[5]) || !(args[5] & 1)) return false;
                if (typeof args[0] !== 'string' || typeof args[1] !== 'string'
                    || ![args[2], args[3], args[6]].every(Number.isFinite)
                    || typeof args[7] !== 'boolean' || typeof args[9] !== 'boolean') return false;
                state.loop = args;
                break;
            case 'stopAnimTask':
                if (!state.loop || args[0] !== state.loop[0] || args[1] !== state.loop[1]) return false;
                delete state.loop;
                break;
            case 'clearPedTasks':
            case 'clearPedTasksImmediately':
                if (!state.loop) return false;
                delete state.loop;
                break;
            default: return false;
        }
        if (state.lod === undefined && !state.reset && !state.components.size
            && !state.clearProps && !state.props.size && !state.loop) {
            forgetPedSetup(host);
            return true;
        }
        if (!pendingPedSetup.has(host)) {
            pendingPedSetup.set(host, state);
            if (pendingPedSetup.size === 1) {
                mint.on('gameEntityCreate', applyPedSetup);
                mint.on('baseObjectRemove', forgetPedSetup);
            }
        }
        return true;
    }
    function applyPedSetup(host) {
        if (!pendingPedSetup.has(host)) return;
        if (!host.valid || !owned.has(host)) return forgetPedSetup(host);
        const handle = host.scriptID;
        const state = pendingPedSetup.get(host);
        if (!state || !Number.isInteger(handle) || handle <= 0) return;
        forgetPedSetup(host);
        if (state.lod !== undefined) hooks.native('setEntityLodDist', handle, state.lod);
        if (state.reset) hooks.native('setPedDefaultComponentVariation', handle);
        for (const args of state.components.values()) hooks.native('setPedComponentVariation', handle, ...args);
        if (state.clearProps) hooks.native('clearAllPedProps', handle);
        for (const [slot, args] of state.props) {
            if (args) hooks.native('setPedPropIndex', handle, ...args);
            else hooks.native('clearPedProp', handle, slot);
        }
        if (state.loop) hooks.native('taskPlayAnim', handle, ...state.loop);
    }
    function forgetVehicleVisuals(host) {
        if (!pendingVehicleVisuals.delete(host) || pendingVehicleVisuals.size) return;
        mint.off('gameEntityCreate', applyVehicleVisuals);
        mint.off('baseObjectRemove', forgetVehicleVisuals);
    }
    function setVehicleVisual(host, name, value) {
        if (!host.valid) throw new Error('Vehicle is no longer valid');
        if (!pendingVehicleVisuals.has(host)) {
            pendingVehicleVisuals.set(host, {});
            if (pendingVehicleVisuals.size === 1) {
                mint.on('gameEntityCreate', applyVehicleVisuals);
                mint.on('baseObjectRemove', forgetVehicleVisuals);
            }
        }
        pendingVehicleVisuals.get(host)[name] = value;
        applyVehicleVisuals(host);
    }
    function applyVehicleVisuals(host) {
        if (!pendingVehicleVisuals.has(host)) return;
        if (!owned.has(host) || !host.valid) { forgetVehicleVisuals(host); return; }
        // Reading scriptID may synchronously publish gameEntityCreate; apply only once.
        if (!host.scriptID || !pendingVehicleVisuals.has(host)) return;
        const visual = pendingVehicleVisuals.get(host);
        forgetVehicleVisuals(host);
        const vehicle = wrap(host);
        if ('numberPlate' in visual) vehicle.setNumberPlateText(visual.numberPlate);
        if ('locked' in visual) vehicle.setDoorsLocked(visual.locked ? 2 : 1);
        if ('engine' in visual) vehicle.setEngineOn(visual.engine, true, true);
        if (visual.color) {
            if (Array.isArray(visual.color[0])) {
                vehicle.setCustomPrimaryColour(...visual.color[0]);
                vehicle.setCustomSecondaryColour(...visual.color[1]);
            } else vehicle.setColours(...visual.color);
        }
    }
    function options(value, allowed) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Entity options must be an object');
        for (const name of Object.keys(value)) if (!allowed.includes(name)) unsupported(`entity option ${name}`);
    }
    function create(className, args, dimension) {
        if (typeof mint[className] !== 'function') return unsupported(`MiNT ${className} constructor`);
        const hostDimension = dimension === undefined ? undefined : toDimension(dimension);
        const host = new mint[className](...args);
        try {
            if (hostDimension !== undefined && host.dimension !== hostDimension) host.dimension = hostDimension;
            // The client forwards shape events only for the local player.
            if (!server && classes.colshapes.includes(className) && 'playersOnly' in host) host.playersOnly = true;
            owned.add(host);
            return wrap(host);
        } catch (error) { host.destroy(); throw error; }
    }
    for (const [name, names] of Object.entries(classes)) {
        // MiNT's base pools already include LocalVehicle, LocalObject and LocalPed.
        const poolNames = ['vehicles', 'objects', 'peds'].includes(name) ? names.slice(0, 1) : names;
        // LocalPlayer inherits Player.all and Player.streamedIn. Reading either getter twice
        // materializes two host snapshots even when the resulting entries are identical.
        const hostClasses = poolNames.map(key => mint[key]).filter((Type, index, list) =>
            typeof Type === 'function' && (index === 0 || typeof list[0] !== 'function'
                || !(Type.prototype instanceof list[0]) || Object.hasOwn(Type, 'all')));
        const member = host => !!host && host.valid && kindOf(host) === name;
        const collect = read => {
            const snapshot = hostClasses.length === 1 ? read(hostClasses[0]) : hostClasses.flatMap(read);
            return [...new Set(snapshot)].filter(member);
        };
        const all = () => collect(Type => Type.all ?? []);
        const find = (id, method, key) => {
            if (!Number.isSafeInteger(id) || id < 0 || (key === 'scriptID' && id === 0)) return null;
            for (const Type of hostClasses) {
                if (typeof Type[method] === 'function') {
                    const host = Type[method](id);
                    if (member(host) && host[key] === id) return host;
                } else {
                    const host = (Type.all ?? []).find(item => member(item) && item[key] === id);
                    if (host) return host;
                }
            }
            return null;
        };
        const byId = id => find(id, 'getByID', 'id');
        const distanceSqr = (position, host) => {
            const pos = name === 'colshapes' && isA(host, 'ColshapeCylinder') ? tubeCenter(host, host.pos) : host.pos;
            return position.distanceSqr(Array.isArray(pos) ? new Vector3(pos) : pos);
        };
        const closest = (position, dimension, limit) => {
            position = new Vector3(position);
            if (limit === 0) return [];
            const ranked = [];
            let nearest, best = Infinity;
            for (const host of all()) {
                if (dimension !== undefined && host.dimension !== dimension) continue;
                const distance = distanceSqr(position, host);
                if (limit !== 1) ranked.push({ host, distance });
                else if (!nearest || distance < best) {
                    nearest = host;
                    best = distance;
                }
            }
            if (limit === 1) return nearest ? [wrap(nearest)] : [];
            return ranked.sort((a, b) => a.distance - b.distance).slice(0, limit).map(entry => wrap(entry.host));
        };
        const pool = {
            get length() { return all().length; },
            get size() { return this.length; },
            at(id) { return wrap(byId(id)); },
            atRemoteId(id) { return wrap(server ? byId(id) : find(id, 'getByRemoteID', 'remoteID')); },
            atHandle(handle) {
                return server ? unsupported(`${name}.atHandle on server`) : wrap(find(handle, 'getByScriptID', 'scriptID'));
            },
            exists(value) {
                if (typeof value === 'number') return byId(value) !== null;
                if (!server && name === 'objects' && value instanceof BorrowedObject) return value.valid;
                const host = hosts.get(value);
                return !!host && host.valid && kindOf(host) === name;
            },
            toArray() { return all().map(wrap); },
            toArrayFast() { return this.toArray(); },
            forEach(callback) { this.toArray().forEach(callback); },
            forEachFast(callback) { this.forEach(callback); },
            apply(callback, ...args) { for (const entity of this.toArray()) callback(entity, ...args); },
            forEachInDimension(dimension, callback) {
                dimension = toDimension(dimension);
                all().filter(host => host.dimension === dimension).map(wrap).forEach(callback);
            },
            forEachInRange(position, range, dimension, callback) {
                if (typeof dimension === 'function') { callback = dimension; dimension = undefined; }
                if (dimension !== undefined) dimension = toDimension(dimension);
                position = new Vector3(position);
                const squared = range >= 0 ? range * range : -1;
                all().filter(host => (dimension === undefined || host.dimension === dimension)
                    && distanceSqr(position, host) <= squared).map(wrap).forEach(callback);
            },
            getClosest(position, limit = 1) {
                return closest(position, undefined, limit);
            },
            getClosestInDimension(position, dimension, limit = 1) {
                return closest(position, toDimension(dimension), limit);
            },
            get streamed() {
                if (server) return unsupported(`${name}.streamed on server`);
                // World-object pools without streamedIn still require the per-entity fallback.
                return collect(Type => Type.streamedIn
                    ?? (Type.all ?? []).filter(host => member(host) && host.isStreamedIn)).map(wrap);
            },
            forEachInStreamRange(callback) { this.streamed.forEach(callback); },
            [Symbol.iterator]() { return this.toArray()[Symbol.iterator](); },
            new() { return unsupported(`${name}.new`); },
        };
        pools[name] = pool;
    }
    if (!server) Object.defineProperty(pools.players, 'local', { get: () => wrap(mint.Player?.local) });
    if (!server) pools.pickups.new = () => warn('mp.pickups.new', localPickupMigration);
    if (server) {
        pools.players.broadcast = message => {
            chatText(message);
            pools.players.forEach(player => player.outputChatBox(message));
        };
        pools.players.broadcastInDimension = (dimension, message) => {
            chatText(message);
            pools.players.forEachInDimension(dimension, player => player.outputChatBox(message));
        };
        pools.players.broadcastInRange = (position, range, dimension, message) => {
            if (typeof dimension === 'string' && message === undefined) {
                message = dimension;
                dimension = undefined;
            } else toDimension(dimension);
            if (!Number.isFinite(range) || range < 0) throw new TypeError('Range must be a finite nonnegative number');
            chatText(message);
            pools.players.forEachInRange(position, range, dimension, player => player.outputChatBox(message));
        };
        for (const name of ['call', 'callUnreliable']) pools.players[name] = (players, event, args = []) => {
            if (!Array.isArray(players)) {
                args = event === undefined ? [] : event;
                event = players;
                players = pools.players.toArray();
            }
            checkCall(event, args);
            for (const player of players) {
                if (!hosts.has(player) || kindOf(unwrap(player)) !== 'players' || !unwrap(player).valid) {
                    throw new TypeError('players.call recipients must be valid players from this bridge');
                }
            }
            for (const player of players) player[name](event, args);
        };
        pools.players.callInDimension = (dimension, event, args = []) => {
            toDimension(dimension);
            pools.players.forEachInDimension(dimension, player => player.call(event, args));
        };
        pools.players.callInRange = (position, range, dimension, event, args = []) => {
            if (typeof dimension === 'string') {
                args = event === undefined ? [] : event;
                event = dimension;
                dimension = undefined;
            } else toDimension(dimension);
            if (!Number.isFinite(range) || range < 0) throw new TypeError('Range must be a finite nonnegative number');
            if (typeof event !== 'string' || !event) throw new TypeError('Event name must be a nonempty string');
            if (!Array.isArray(args)) throw new TypeError('players.callInRange arguments must be an array');
            pools.players.forEachInRange(position, range, dimension, player => player.call(event, args));
        };
    }
    pools.vehicles.new = (model, position, opts = {}) => {
        model = modelHash(model);
        options(opts, ['heading', 'dimension', 'numberPlate', 'locked', 'engine', 'color']);
        const color = 'color' in opts ? vehicleColor(opts.color) : undefined;
        const pos = xyz(position), rot = { x: 0, y: 0, z: radians(opts.heading ?? 0) };
        const vehicle = server ? create('Vehicle', [model, pos, rot], opts.dimension ?? 0)
            : create('LocalVehicle', [model, toDimension(opts.dimension ?? 0), pos, rot]);
        try {
            for (const key of ['numberPlate', 'locked', 'engine']) if (key in opts) vehicle[key] = opts[key];
            if (color) {
                if (server) {
                    if (Array.isArray(color[0])) vehicle.setColorRGB(...color.flat());
                    else vehicle.setColor(...color);
                } else {
                    const host = unwrap(vehicle);
                    setVehicleVisual(host, 'color', color);
                }
            }
            return vehicle;
        } catch (error) { vehicle.destroy(); throw error; }
    };
    if (!server) pools.objects.newWeak = handle => {
        if (disposed) throw new Error('Bridge has been disposed');
        integer(handle, 0, 0x7fffffff, 'Object handle');
        if (!handle) return null;
        if (!hooks.native) return unsupported('mp.objects.newWeak: native bridge');
        return isGameObject(handle) ? new BorrowedObject(handle) : null;
    };
    pools.objects.new = (model, position, opts = {}) => {
        model = modelHash(model);
        options(opts, ['rotation', 'dimension', 'alpha']);
        const pos = xyz(position), rot = rotation(opts.rotation ?? 0, radians);
        const object = server ? create('Object', [model, pos, rot, opts.alpha ?? 255], opts.dimension ?? 0)
            : create('LocalObject', [model, pos, rot], opts.dimension ?? 0);
        try { if (!server && opts.alpha !== undefined) object.alpha = opts.alpha; return object; }
        catch (error) { object.destroy(); throw error; }
    };
    pools.peds.new = (model, position, opts, dimension = 0) => {
        model = modelHash(model);
        if (!server && (typeof opts === 'number' || opts === undefined)) opts = { heading: opts ?? 0, dimension };
        if (opts === undefined) opts = {};
        options(opts, server ? ['heading', 'dimension', 'dynamic', 'frozen', 'invincible']
            : ['heading', 'dimension', 'streamingDistance', 'frozen']);
        const pos = xyz(position), rot = { x: 0, y: 0, z: radians(opts.heading ?? 0) };
        const dynamic = opts.dynamic === undefined ? true : boolean(opts.dynamic);
        if (opts.frozen !== undefined) boolean(opts.frozen);
        const invincible = opts.invincible === undefined ? false : boolean(opts.invincible);
        if (server && !dynamic && opts.invincible === false) unsupported('server peds.new invincible: false requires dynamic: true in MiNT');
        const ped = server ? create('Ped', [model, pos, rot, undefined, !dynamic, toDimension(opts.dimension ?? 0), true, invincible])
            : create('LocalPed', [model, toDimension(opts.dimension ?? 0), pos, rot, true,
                number(opts.streamingDistance === undefined ? 500 : opts.streamingDistance, 0, 100000, 'Ped streaming distance')]);
        try {
            if (invincible && !unwrap(ped).invincible) unsupported('ped.invincible requires an updated MiNT server');
            if (opts.frozen !== undefined) {
                if (!('frozen' in ped)) unsupported('ped.frozen requires a host with LocalPed.frozen');
                ped.frozen = opts.frozen;
            }
            return ped;
        }
        catch (error) { ped.destroy(); throw error; }
    };
    pools.blips.new = (sprite, position, opts = {}) => {
        options(opts, ['name', 'scale', 'color', 'alpha', 'shortRange', 'rotation', 'dimension', ...(server ? [] : ['drawDistance', 'radius'])]);
        if ('drawDistance' in opts) number(opts.drawDistance, 0, 100000, 'Blip draw distance');
        if ('rotation' in opts) number(opts.rotation, -360000, 360000, 'Blip rotation');
        const { x, y, z } = xyz(position);
        const blip = !server && opts.radius !== undefined && opts.radius !== 0
            ? create('RadiusBlip', [x, y, z, number(opts.radius, 0.0001, 100000, 'Blip radius')], opts.dimension ?? 0)
            : create('PointBlip', server ? [x, y, z, true] : [x, y, z], opts.dimension ?? 0);
        try { blip.sprite = sprite; for (const key of ['name', 'scale', 'color', 'alpha', 'shortRange', 'rotation', 'drawDistance']) if (key in opts) blip[key] = opts[key]; return blip; }
        catch (error) { blip.destroy(); throw error; }
    };
    pools.markers.new = (type, position, scale, opts = {}) => {
        if (Array.isArray(opts)) opts = { color: opts };
        options(opts, ['color', 'dimension', 'direction', 'rotation', 'visible']);
        const marker = create('Marker', [type, xyz(position), rgba(opts.color)], opts.dimension ?? 0);
        try { marker.scale = scale; for (const key of ['direction', 'rotation', 'visible']) if (key in opts) marker[key] = opts[key]; return marker; }
        catch (error) { marker.destroy(); throw error; }
    };
    pools.checkpoints.new = (type, position, radius, opts = {}) => {
        options(opts, ['color', 'dimension', 'visible', 'direction']);
        const pos = xyz(position), color = rgba(opts.color), nextPos = xyz(opts.direction ?? position);
        const checkpoint = server ? create('Checkpoint', [type, pos, radius, radius, color, 400], opts.dimension ?? 0)
            : create('Checkpoint', [type, pos, nextPos, radius, radius, color, color, 400], opts.dimension ?? 0);
        try {
            if (server && opts.direction !== undefined) checkpoint.destination = nextPos;
            if ('visible' in opts) checkpoint.visible = opts.visible;
            return checkpoint;
        }
        catch (error) { checkpoint.destroy(); throw error; }
    };
    pools.labels.new = (text, position, opts = {}) => {
        options(opts, ['color', 'dimension', 'drawDistance', 'font', 'los', 'fontSize', 'scale']);
        const font = labelFont(opts.font);
        const los = opts.los === undefined ? false : boolean(opts.los);
        if (los && !server && typeof mint.TextLabel?.prototype.hideThisFrame !== 'function') {
            unsupported('label LOS requires MiNT TextLabel.hideThisFrame');
        }
        const args = [text, font, opts.fontSize ?? 16, labelScale(opts.scale ?? 1), xyz(position), xyz(0), rgba(opts.color), 0, rgba([0, 0, 0, 0])];
        const distance = opts.drawDistance ?? 100;
        const label = server ? create('TextLabel', [...args, toDimension(opts.dimension ?? 0), distance, mint.TextLabelAlignment?.Center ?? 2, true, true])
            : create('TextLabel', [...args, true, distance], opts.dimension ?? 0);
        try {
            if (!server) { const host = unwrap(label); host.align = mint.TextLabelAlignment?.Center ?? 2; host.faceCamera = true; }
            if (los) label.los = true;
            return label;
        } catch (error) { label.destroy(); throw error; }
    };
    if (server) pools.pickups.new = (model, position, opts = {}) => {
        model = modelHash(model);
        options(opts, ['value', 'alpha', 'dimension']);
        const alpha = opts.alpha === undefined ? 255 : integer(opts.alpha, 0, 255, 'Pickup alpha');
        const { x, y, z } = xyz(position);
        const pickup = create('Pickup', [model, x, y, z, 0, 0, 0, opts.value ?? 0, 0, toDimension(opts.dimension ?? 0), undefined, alpha]);
        if (alpha !== 255 && pickup.alpha !== alpha) {
            pickup.destroy();
            return unsupported('pickup.alpha requires an updated MiNT server');
        }
        return pickup;
    };
    pools.colshapes.newSphere = (x, y, z, radius, dimension = 0) => create('ColshapeSphere', [x, y, z, radius], dimension);
    pools.colshapes.newTube = (x, y, z, height, radius, dimension = 0) => {
        if (!Number.isFinite(z) || !Number.isFinite(height) || height <= 0)
            throw new RangeError('Tube requires a finite Z and a positive finite height');
        return create('ColshapeCylinder', [x, y, z - height, radius, height * 2], dimension);
    };
    pools.colshapes.newCircle = (x, y, radius, dimension = 0) => create('ColshapeCircle', [x, y, radius], dimension);
    pools.colshapes.newRectangle = (x, y, width, height, dimension = 0) => create('ColshapeRectangle', [x, y, x + width, y + height], dimension);
    pools.colshapes.newCuboid = (x, y, z, width, depth, height, dimension = 0) => create('ColshapeCuboid', [x, y, z, x + width, y + depth, z + height], dimension);
    return { Player, pools, wrap, unwrap, toHost, fromHost, finishSpawn, dispose() {
        playerVoice?.dispose();
        for (const host of playerBlips.keys()) removePlayerBlip(host);
        for (const host of pendingVehicleVisuals.keys()) forgetVehicleVisuals(host);
        for (const host of pendingPedSetup.keys()) forgetPedSetup(host);
        for (const host of blipRanges.keys()) forgetBlipRange(host);
        for (const host of owned) if (host.valid) host.destroy();
        owned.clear();
        disposed = true;
        wrappers = new WeakMap();
        hosts = new WeakMap();
        kinds = new WeakMap();
        playerNames = new WeakMap();
        spawnVitals = new WeakMap();
        playerMethods = new WeakMap();
    } };
}
